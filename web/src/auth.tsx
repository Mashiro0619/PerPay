import { createContext, useCallback, useContext, useEffect, useRef, useState, useSyncExternalStore, type ReactNode } from "react";
import { useLocation, useNavigate } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  api,
  ApiError,
  getRestoreSessionHold,
  invalidateSessionRequests,
  queryClient,
  result,
  sessionKey,
  subscribeRestoreSessionHold,
  type AdminSessionEnvelope,
} from "@/api/client";
import { AuthErrorCard, AuthLoadingCard, AuthShell } from "@/components/auth-shell";
import { LoginForm } from "@/components/login-form";
import { clearOnboardingDeferrals } from "@/lib/onboarding";
import { OVERLAY_HISTORY_KEY, OVERLAY_PARAMETER, legacyOverlayLocation, overlayBackground, stateRecord } from "@/lib/overlay-navigation";
const SessionContext = createContext<{
  username: string;
  forget: () => void;
  error: Error | null;
  retry: () => void;
}>({
  username: "admin",
  forget: () => undefined,
  error: null,
  retry: () => undefined,
});
export const useSession = () => useContext(SessionContext);

export function AuthBoundary({ children }: { children: ReactNode }) {
  const authenticated = useRef(false);
  const restoreSessionHold = useSyncExternalStore(subscribeRestoreSessionHold, getRestoreSessionHold);
  const [resetOverlay, setResetOverlay] = useState(false);
  const finishReset = useCallback(() => setResetOverlay(false), []);
  const session = useQuery<AdminSessionEnvelope | null>({
    queryKey: sessionKey,
    queryFn: ({ signal }) => result(api.getAdministratorSession({ signal })),
    retry: false,
    staleTime: 60_000,
    enabled: restoreSessionHold === null,
  });
  if (session.data && !resetOverlay) authenticated.current = true;
  const forget = () => {
    // Initial sign-in may restore a shared record URL. An expired authenticated
    // session must discard its foreground request and editor before signing in again.
    if (authenticated.current) {
      authenticated.current = false;
      setResetOverlay(true);
    }
    clearOnboardingDeferrals();
    try {
      const previewInstance = window.sessionStorage.getItem("perpay:preview-instance");
      window.sessionStorage.clear();
      if (previewInstance !== null) {
        window.sessionStorage.setItem("perpay:preview-instance", previewInstance);
      }
    } catch {}
    invalidateSessionRequests();
    void queryClient.cancelQueries();
    queryClient.removeQueries({
      predicate: (query) => query.queryKey[0] !== "session",
    });
    queryClient.getMutationCache().clear();
    queryClient.setQueryData(sessionKey, null);
  };
  useEffect(() => {
    const onPageShow = (event: PageTransitionEvent) => {
      if (event.persisted && authenticated.current) {
        void session.refetch();
      }
    };
    window.addEventListener("perpay:session-expired", forget);
    window.addEventListener("pageshow", onPageShow);
    return () => {
      window.removeEventListener("perpay:session-expired", forget);
      window.removeEventListener("pageshow", onPageShow);
    };
  }, [session.refetch]);
  const rejected =
    restoreSessionHold === null &&
    session.error instanceof ApiError &&
    [401, 403].includes(session.error.status);
  useEffect(() => {
    if (rejected) forget();
  }, [rejected]);

  if (session.isPending)
    return (
      <AuthShell>
        <AuthLoadingCard
          title="正在检查登录状态"
          label="正在检查登录状态…"
        />
      </AuthShell>
    );
  if (session.isError && !session.data && !rejected) {
    return (
      <AuthShell>
        <AuthErrorCard
          title="无法检查登录状态"
          error={session.error}
          retry={() => {
            void session.refetch();
          }}
        />
      </AuthShell>
    );
  }
  if (!session.data || rejected || resetOverlay)
    return (
      <>
      {resetOverlay && <ResetExpiredOverlay onComplete={finishReset} />}
      <AuthPage
        onLogin={() => {
          void session.refetch();
        }}
      />
      </>
    );
  return (
    <SessionContext
      value={{
        username: session.data.data.username,
        forget,
        error: restoreSessionHold === null ? session.error : null,
        retry: () => {
          void session.refetch();
        },
      }}
    >
      {children}
    </SessionContext>
  );
}

/** Runs after the protected subtree and its single navigation blocker unmount. */
function ResetExpiredOverlay({ onComplete }: { onComplete: () => void }) {
  const location = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const legacy = legacyOverlayLocation(location);
    const state = { ...stateRecord(location.state) };
    const hadHistory = Object.hasOwn(state, OVERLAY_HISTORY_KEY);
    delete state[OVERLAY_HISTORY_KEY];
    if (legacy || hadHistory || new URLSearchParams(location.search).has(OVERLAY_PARAMETER)) {
      void Promise.resolve(navigate(overlayBackground(legacy?.to ?? location), {
        replace: true, state, preventScrollReset: true, viewTransition: false,
      })).then(onComplete);
    } else onComplete();
  }, [location, navigate, onComplete]);
  return null;
}

export function AuthPage({ onLogin }: { onLogin: () => void }) {
  return <LoginForm onLogin={onLogin} />;
}
