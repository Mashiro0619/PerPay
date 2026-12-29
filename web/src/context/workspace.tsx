import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
  type ReactNode,
} from "react";
import { useLocation, useMatch } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  api,
  isAccessLostError,
  result,
  type AlipayAccount,
  type RuntimeSettings,
  type Site,
  type SystemStatus,
} from "@/api/client";
import { naturalCollator, shortId } from "@/lib/format";
import { extractSiteScope } from "@/lib/scope";
import { fetchWorkItemsSummary } from "@/lib/site-api";
import { useAuth } from "./auth";

export const sitesKey = ["sites"] as const;
export const statusKey = ["status"] as const;
export const settingsKey = ["settings"] as const;
export const accountsKey = ["alipay-accounts"] as const;
export const workItemsSummaryKey = (siteId: string | null) =>
  ["work-items-summary", siteId] as const;

interface TestPaymentDialogState {
  readonly open: boolean;
  readonly siteId: string | null;
  readonly key: number;
}

interface WorkspaceContextValue {
  readonly studio: boolean;
  readonly siteId: string | null;
  readonly activeSite: Site | null;
  readonly sites: readonly Site[];
  readonly sitesLoading: boolean;
  readonly sitesLoaded: boolean;
  readonly sitesHasMore: boolean;
  readonly accounts: readonly AlipayAccount[];
  readonly status: SystemStatus | null;
  readonly statusError: unknown;
  readonly refetchStatus: () => void;
  readonly settings: RuntimeSettings | null;
  readonly settingsError: unknown;
  readonly refetchSettings: () => void;
  readonly workItemCount: number | undefined;
  readonly refetchWorkItems: () => void;
  readonly workItemsSummary: SystemStatus["work_items"] | null;
  readonly workItemsLoading: boolean;
  readonly setCommandOpen: (open: boolean) => void;
  readonly openTestPayment: (defaultSiteId?: string | null) => void;
  readonly closeTestPayment: () => void;
  readonly siteName: (clientId: string | null | undefined) => string;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);
const DialogContext = createContext<{
  readonly commandOpen: boolean;
  readonly testPayment: TestPaymentDialogState;
} | null>(null);

/** Only the dialogs and views that must hide covered content observe visibility. */
export function useWorkspaceDialogs() {
  const value = useContext(DialogContext);
  if (!value) throw new Error("useWorkspaceDialogs must be used inside WorkspaceProvider");
  return value;
}

export function useSiteQuery(clientId: string | null, options: { enabled?: boolean; staleTime?: number } = {}) {
  const query = useQuery({
    ...options,
    queryKey: ["site", clientId],
    enabled: !!clientId && options.enabled !== false,
    queryFn: ({ signal }) => result(api.getSite({ path: { clientId: clientId! }, signal })),
  });
  const site = query.data?.data;
  return { query, site: site?.client_id === clientId ? site : null };
}

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { session, restoreHold } = useAuth();
  const enabled = session !== null && restoreHold === null;
  const location = useLocation();
  const siteId = useMemo(() => extractSiteScope(location.pathname), [location.pathname]);

  const defaultsStudio = useMatch("/settings/site-defaults/checkout");
  const section = useMatch("/sites/:clientId/settings/:section")?.params.section;
  const studio = Boolean(defaultsStudio) || section === "checkout" || section === "display";

  const [commandOpen, setCommandOpen] = useState(false);
  const [testPayment, setTestPayment] = useState<TestPaymentDialogState>({ open: false, siteId: null, key: 0 });

  // The studio unmounts both dialogs. Do not reopen an empty form on history navigation.
  if (studio && testPayment.open) setTestPayment({ ...testPayment, open: false });
  if (studio && commandOpen) setCommandOpen(false);

  useEffect(() => {
    if (!enabled || studio) return;
    const handleKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !event.isComposing &&
        event.key.toLowerCase() === "k"
      ) {
        if (commandOpen) {
          event.preventDefault();
          setCommandOpen(false);
          return;
        }
        // Avoid opening command palette over another blocking modal dialog or drawer.
        if (
          document.querySelector(
            '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"]',
          )
        ) {
          return;
        }
        event.preventDefault();
        setCommandOpen(true);
      }
    };
    window.addEventListener("keydown", handleKey);
    return () => window.removeEventListener("keydown", handleKey);
  }, [enabled, studio, commandOpen]);

  const sitesQuery = useQuery({
    queryKey: sitesKey,
    enabled,
    staleTime: 30_000,
    queryFn: ({ signal }) => result(api.listSites({ query: { limit: 100 }, signal })),
  });

  const statusQuery = useQuery({
    queryKey: statusKey,
    enabled,
    staleTime: 20_000,
    refetchInterval: 45_000,
    queryFn: ({ signal }) => result(api.getAdministratorSystemStatus({ signal })),
  });

  const settingsQuery = useQuery({
    queryKey: settingsKey,
    enabled,
    staleTime: 60_000,
    queryFn: ({ signal }) => result(api.getRuntimeSettings({ signal })),
  });

  const status = statusQuery.data?.data ?? null;
  const settings = settingsQuery.data?.data ?? null;
  const catalog = sitesQuery.data;
  const sitesHasMore = Boolean(catalog?.page.next_cursor);
  const sites = useMemo(() => {
    const raw = catalog?.data ?? [];
    return [...raw].sort((a, b) => {
      if (a.configuration.accepting_orders !== b.configuration.accepting_orders) {
        return a.configuration.accepting_orders ? -1 : 1;
      }
      return naturalCollator.compare(a.configuration.name, b.configuration.name);
    });
  }, [catalog]);
  const siteMap = useMemo(() => new Map(sites.map((s) => [s.client_id, s])), [sites]);
  const listedSite = siteId ? siteMap.get(siteId) : undefined;
  const inScope = siteId !== null && !isAccessLostError(sitesQuery.error) &&
    (!sitesQuery.isSuccess || sitesHasMore || !!listedSite);
  const { site: fetchedSite } = useSiteQuery(siteId, {
    enabled: enabled && inScope && !listedSite && (sitesHasMore || sitesQuery.isError),
    staleTime: 30_000,
  });
  const activeSite = inScope ? listedSite ?? fetchedSite : null;

  const workItemsSummaryQuery = useQuery({
    queryKey: workItemsSummaryKey(siteId),
    enabled: enabled && inScope,
    staleTime: 20_000,
    refetchInterval: 45_000,
    queryFn: ({ signal }) => fetchWorkItemsSummary(siteId, signal),
  });

  const siteName = useCallback(
    (id: string | null | undefined) => {
      if (!id) return "—";
      if (activeSite?.client_id === id) return activeSite.configuration.name;
      return siteMap.get(id)?.configuration.name ?? shortId(id);
    },
    [activeSite, siteMap],
  );

  const openTestPayment = useCallback(
    (defaultSiteId?: string | null) => {
      const id = defaultSiteId ?? siteId ?? sites[0]?.client_id ?? null;
      setTestPayment(({ key }) => ({ open: true, siteId: id, key: key + 1 }));
    },
    [siteId, sites],
  );

  const closeTestPayment = useCallback(() => {
    setTestPayment((current) => ({ ...current, open: false }));
  }, []);

  const workQuery = siteId ? workItemsSummaryQuery : statusQuery;
  const workSummary = siteId ? null : status?.work_items ?? null;
  const workItemCount = workQuery.isError ? undefined : inScope
    ? workItemsSummaryQuery.data?.data.total
    : workSummary?.total;
  const value = useMemo<WorkspaceContextValue>(
    () => ({
      studio,
      siteId,
      activeSite,
      sites,
      sitesLoading: sitesQuery.isPending,
      sitesLoaded: sitesQuery.isSuccess,
      sitesHasMore,
      accounts: status?.alipay_accounts ?? [],
      status,
      statusError: statusQuery.error,
      refetchStatus: statusQuery.refetch,
      settings,
      settingsError: settingsQuery.error,
      refetchSettings: settingsQuery.refetch,
      workItemCount,
      refetchWorkItems: workQuery.refetch,
      workItemsSummary: workSummary,
      workItemsLoading: workQuery.isPending,
      setCommandOpen,
      openTestPayment,
      closeTestPayment,
      siteName,
    }),
    [
      studio,
      siteId,
      activeSite,
      sites,
      sitesQuery.isPending,
      sitesQuery.isSuccess,
      sitesHasMore,
      status,
      statusQuery.error,
      statusQuery.refetch,
      settings,
      settingsQuery.error,
      settingsQuery.refetch,
      workSummary,
      workItemCount,
      workQuery.refetch,
      workQuery.isPending,
      openTestPayment,
      closeTestPayment,
      siteName,
    ],
  );

  const dialogs = useMemo(() => ({ commandOpen, testPayment }), [commandOpen, testPayment]);
  return (
    <WorkspaceContext.Provider value={value}>
      <DialogContext.Provider value={dialogs}>{children}</DialogContext.Provider>
    </WorkspaceContext.Provider>
  );
}

export function useWorkspace(): WorkspaceContextValue {
  const ctx = useContext(WorkspaceContext);
  if (!ctx) throw new Error("useWorkspace must be used inside WorkspaceProvider");
  return ctx;
}

// Small workspaces use local command filtering. Only search the server for a truncated list.
export function useSiteOptions(search: string) {
  const { sites, sitesHasMore, activeSite } = useWorkspace();
  const term = sitesHasMore ? search.trim() : "";
  const [q, setQ] = useState("");
  useEffect(() => {
    if (!term) {
      setQ("");
      return;
    }
    const timer = window.setTimeout(() => setQ(term), 200);
    return () => window.clearTimeout(timer);
  }, [term]);
  const searching = !!term && term.length <= 128;
  const searchReady = searching && q === term;
  const remote = useQuery({
    queryKey: [...sitesKey, "search", q],
    enabled: searchReady,
    queryFn: ({ signal }) => result(api.listSites({ query: { q, limit: 100 }, signal })),
    staleTime: 30_000,
  });
  const matches = searchReady ? remote.data?.data : undefined;
  const options = useMemo(() => {
    const byId = new Map(sites.map((site) => [site.client_id, site]));
    if (activeSite) byId.set(activeSite.client_id, activeSite);
    for (const site of matches ?? []) byId.set(site.client_id, site);
    return [...byId.values()];
  }, [activeSite, sites, matches]);
  return {
    options,
    loading: searching && (!searchReady || remote.isPending),
    failed: searchReady && remote.isError,
  };
}
