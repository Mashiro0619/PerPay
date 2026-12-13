import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import { useQuery } from "@tanstack/react-query";
import {
  api,
  ApiError,
  getRestoreSessionHold,
  invalidateSessionRequests,
  queryClient,
  result,
  sessionKey,
  setLoggingOut,
  subscribeRestoreSessionHold,
} from "@/api/client";
import { isReadOnlyDemo, previewInstanceChanged } from "@/demo-mode";

export interface AdminSession {
  readonly username: string;
  readonly idle_expires_at: string;
  readonly absolute_expires_at: string;
  readonly temporaryPreview?: boolean;
}

function isTemporaryPreview(response: Response): boolean {
  return response.headers?.get("X-PerPay-Demo")?.includes("storage=temporary") === true;
}

interface AuthContextValue {
  readonly initialized: boolean;
  readonly setupTokenRequired: boolean;
  readonly demoReadOnly: boolean;
  readonly restoreHold: string | null;
  readonly session: AdminSession | null;
  readonly sessionError: unknown;
  readonly retrySession: () => void;
  readonly loading: boolean;
  readonly expiredNotice: string | null;
  readonly clearExpiredNotice: () => void;
  readonly markInitialized: () => void;
  readonly login: (password: string, rememberMe: boolean) => Promise<{ previewReset: boolean }>;
  readonly setup: (
    password: string,
    setupToken?: string,
    options?: { markInitialized?: boolean },
  ) => Promise<void>;
  readonly logout: () => Promise<void>;
  readonly forceSignedOut: (notice?: string) => void;
}

const AuthContext = createContext<AuthContextValue | null>(null);

function readMetaFlag(name: string, fallback: boolean): boolean {
  if (typeof document === "undefined") return fallback;
  const raw = document.querySelector(`meta[name="${name}"]`)?.getAttribute("content");
  if (raw === "true") return true;
  if (raw === "false") return false;
  return fallback;
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [initialized, setInitialized] = useState<boolean>(() => readMetaFlag("perpay-initialized", true));
  const [setupTokenRequired, setSetupTokenRequired] = useState<boolean>(() =>
    readMetaFlag("perpay-setup-token-required", false),
  );
  const [expiredNotice, setExpiredNotice] = useState<string | null>(null);
  const restoreHold = useSyncExternalStore(subscribeRestoreSessionHold, getRestoreSessionHold, () => null);
  const demoReadOnly = isReadOnlyDemo();

  const sessionQuery = useQuery({
    queryKey: sessionKey,
    enabled: initialized && restoreHold === null,
    staleTime: 60_000,
    retry: false,
    refetchOnWindowFocus: false,
    queryFn: async ({ signal }): Promise<AdminSession | null> => {
      try {
        const res = await api.getAdministratorSession({ signal });
        if (res.error instanceof Error && res.error.name === "AbortError") {
          throw res.error;
        }
        if (signal.aborted) {
          throw new DOMException("The operation was aborted.", "AbortError");
        }
        if (res.response?.status === 401) return null;
        if (!res.response?.ok || !res.data?.data) {
          throw new ApiError(res.response, res.error);
        }
        return {
          temporaryPreview: isTemporaryPreview(res.response),
          username: res.data.data.username,
          idle_expires_at: res.data.data.idle_expires_at,
          absolute_expires_at: res.data.data.absolute_expires_at,
        };
      } catch (err) {
        if (err instanceof ApiError && err.status === 401) return null;
        if (err instanceof Error && err.name === "AbortError") throw err;
        throw err;
      }
    },
  });

  const clearNonSessionCache = useCallback(() => {
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== sessionKey[0],
    });
    queryClient.getMutationCache().clear();
  }, []);

  const forceSignedOut = useCallback(
    (notice?: string) => {
      invalidateSessionRequests();
      clearNonSessionCache();
      queryClient.setQueryData<AdminSession | null>(sessionKey, null);
      if (notice) setExpiredNotice(notice);
    },
    [clearNonSessionCache],
  );

  useEffect(() => {
    const onExpired = () => {
      forceSignedOut("登录会话已过期或已被撤销，请重新登录。");
    };
    window.addEventListener("perpay:session-expired", onExpired);
    return () => window.removeEventListener("perpay:session-expired", onExpired);
  }, [forceSignedOut]);

  const markInitialized = useCallback(() => {
    queryClient.setQueryData<AdminSession | null>(sessionKey, (prev) => prev ?? null);
    setInitialized(true);
    setSetupTokenRequired(false);
    const meta = document.querySelector<HTMLMetaElement>('meta[name="perpay-initialized"]');
    if (meta) meta.content = "true";
  }, []);

  const setup = useCallback(
    async (
      password: string,
      setupToken?: string,
      options?: { markInitialized?: boolean },
    ) => {
      await result(
        api.setupAdministrator({
          body: {
            password,
            ...(setupToken?.trim() ? { setup_token: setupToken.trim() } : {}),
          },
        }),
      );
      if (options?.markInitialized !== false) {
        markInitialized();
      }
    },
    [markInitialized],
  );

  const login = useCallback(
    async (password: string, rememberMe: boolean) => {
      const response = await api.loginAdministrator({
        body: { password, remember_me: rememberMe },
      });
      if (!response.response?.ok || !response.data?.data) {
        throw new ApiError(response.response, response.error);
      }
      const previewReset = previewInstanceChanged(response.response);
      invalidateSessionRequests();
      clearNonSessionCache();
      setExpiredNotice(null);
      const data = response.data.data;
      queryClient.setQueryData<AdminSession>(sessionKey, {
        temporaryPreview: isTemporaryPreview(response.response),
        username: data.username,
        idle_expires_at: data.idle_expires_at,
        absolute_expires_at: data.absolute_expires_at,
      });
      return { previewReset };
    },
    [clearNonSessionCache],
  );

  const logoutPromiseRef = useRef<Promise<void> | null>(null);

  const logout = useCallback(() => {
    if (logoutPromiseRef.current) return logoutPromiseRef.current;
    const task = (async () => {
      setLoggingOut(true);
      const logoutController = new AbortController();
      const timeoutId = window.setTimeout(() => logoutController.abort(), 5_000);
      try {
        await queryClient.cancelQueries();
        invalidateSessionRequests();
        await result(
          api.logoutAdministratorSession({
            body: {},
            signal: logoutController.signal,
          }),
        );
      } catch {
        // Clear local client state even if session already expired server-side or timed out.
      } finally {
        window.clearTimeout(timeoutId);
        clearNonSessionCache();
        queryClient.setQueryData<AdminSession | null>(sessionKey, null);
        setExpiredNotice(null);
        setLoggingOut(false);
        logoutPromiseRef.current = null;
      }
    })();
    logoutPromiseRef.current = task;
    return task;
  }, [clearNonSessionCache]);

  const refetchSessionFn = sessionQuery.refetch;
  const retrySession = useCallback(() => {
    void refetchSessionFn();
  }, [refetchSessionFn]);

  const clearExpiredNotice = useCallback(() => setExpiredNotice(null), []);

  const value = useMemo<AuthContextValue>(
    () => ({
      initialized,
      setupTokenRequired,
      demoReadOnly,
      restoreHold,
      session: sessionQuery.data ?? null,
      sessionError: sessionQuery.isError ? sessionQuery.error : null,
      retrySession,
      loading: initialized && restoreHold === null && sessionQuery.isPending,
      expiredNotice,
      clearExpiredNotice,
      markInitialized,
      login,
      setup,
      logout,
      forceSignedOut,
    }),
    [
      initialized,
      setupTokenRequired,
      demoReadOnly,
      restoreHold,
      sessionQuery.data,
      sessionQuery.isError,
      sessionQuery.error,
      retrySession,
      sessionQuery.isPending,
      expiredNotice,
      clearExpiredNotice,
      markInitialized,
      login,
      setup,
      logout,
      forceSignedOut,
    ],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

export function useAuth(): AuthContextValue {
  const ctx = useContext(AuthContext);
  if (!ctx) throw new Error("useAuth must be used inside AuthProvider");
  return ctx;
}
