import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from "react";
import { useLocation } from "react-router";
import { useQuery } from "@tanstack/react-query";
import {
  api,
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
  ["work-items-summary", siteId ?? "all"] as const;

interface WorkspaceContextValue {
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
  readonly commandOpen: boolean;
  readonly setCommandOpen: (open: boolean) => void;
  readonly testPaymentOpen: boolean;
  readonly openTestPayment: (defaultSiteId?: string | null) => void;
  readonly closeTestPayment: () => void;
  readonly testPaymentSiteId: string | null;
  readonly siteName: (clientId: string | null | undefined) => string;
}

const WorkspaceContext = createContext<WorkspaceContextValue | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { session, restoreHold } = useAuth();
  const enabled = session !== null && restoreHold === null;
  const location = useLocation();
  const siteId = useMemo(() => extractSiteScope(location.pathname), [location.pathname]);

  const [commandOpen, setCommandOpen] = useState(false);
  const commandOpenRef = useRef(commandOpen);
  commandOpenRef.current = commandOpen;
  const [testPaymentOpen, setTestPaymentOpen] = useState(false);
  const [testPaymentSiteId, setTestPaymentSiteId] = useState<string | null>(null);

  useEffect(() => {
    if (!enabled) return;
    const handleKey = (event: KeyboardEvent) => {
      if (
        (event.metaKey || event.ctrlKey) &&
        !event.altKey &&
        !event.shiftKey &&
        !event.isComposing &&
        event.key.toLowerCase() === "k"
      ) {
        if (commandOpenRef.current) {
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
  }, [enabled]);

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

  const sitesHasMore = Boolean(sitesQuery.data?.page.next_cursor);

  const workItemsSummaryQuery = useQuery({
    queryKey: workItemsSummaryKey(siteId),
    enabled:
      enabled &&
      siteId !== null &&
      (!sitesQuery.isSuccess ||
        sitesHasMore ||
        sitesQuery.data.data.some((s) => s.client_id === siteId)),
    staleTime: 20_000,
    refetchInterval: 45_000,
    queryFn: ({ signal }) => fetchWorkItemsSummary(siteId, signal),
  });

  const sites = useMemo(() => {
    const raw = sitesQuery.data?.data ?? [];
    return [...raw].sort((a, b) => {
      if (a.configuration.accepting_orders !== b.configuration.accepting_orders) {
        return a.configuration.accepting_orders ? -1 : 1;
      }
      return naturalCollator.compare(a.configuration.name, b.configuration.name);
    });
  }, [sitesQuery.data]);
  const siteMap = useMemo(() => new Map(sites.map((s) => [s.client_id, s])), [sites]);
  const listedSite = siteId ? siteMap.get(siteId) : undefined;
  const currentSiteQuery = useQuery({
    queryKey: ["site", siteId],
    enabled: enabled && !!siteId && !listedSite && (sitesHasMore || sitesQuery.isError),
    queryFn: ({ signal }) => result(api.getSite({ path: { clientId: siteId! }, signal })),
    staleTime: 30_000,
  });
  const activeSite = listedSite ?? currentSiteQuery.data?.data ?? null;
  const accounts = useMemo(
    () => statusQuery.data?.data.alipay_accounts ?? [],
    [statusQuery.data],
  );

  const siteName = useCallback(
    (id: string | null | undefined) => {
      if (!id) return "—";
      if (activeSite?.client_id === id) return activeSite.configuration.name;
      return siteMap.get(id)?.configuration.name ?? shortId(id);
    },
    [activeSite, siteMap],
  );

  const refetchStatusFn = statusQuery.refetch;
  const refetchStatus = useCallback(() => {
    void refetchStatusFn();
  }, [refetchStatusFn]);

  const refetchSettingsFn = settingsQuery.refetch;
  const refetchSettings = useCallback(() => {
    void refetchSettingsFn();
  }, [refetchSettingsFn]);

  const openTestPayment = useCallback(
    (defaultSiteId?: string | null) => {
      setTestPaymentSiteId(defaultSiteId ?? siteId ?? sites[0]?.client_id ?? null);
      setTestPaymentOpen(true);
    },
    [siteId, sites],
  );

  const closeTestPayment = useCallback(() => setTestPaymentOpen(false), []);

  const workQuery = siteId ? workItemsSummaryQuery : statusQuery;
  const workItemCount = workQuery.isError ? undefined : siteId
    ? workItemsSummaryQuery.data?.data.total
    : statusQuery.data?.data.work_items?.total;
  const value = useMemo<WorkspaceContextValue>(
    () => ({
      siteId,
      activeSite,
      sites,
      sitesLoading: sitesQuery.isPending,
      sitesLoaded: sitesQuery.isSuccess,
      sitesHasMore,
      accounts,
      status: statusQuery.data?.data ?? null,
      statusError: statusQuery.isError ? statusQuery.error : null,
      refetchStatus,
      settings: settingsQuery.data?.data ?? null,
      settingsError: settingsQuery.isError ? settingsQuery.error : null,
      refetchSettings,
      workItemCount,
      refetchWorkItems: workQuery.refetch,
      workItemsSummary: !siteId ? (statusQuery.data?.data.work_items ?? null) : null,
      workItemsLoading: workQuery.isPending,
      commandOpen,
      setCommandOpen,
      testPaymentOpen,
      openTestPayment,
      closeTestPayment,
      testPaymentSiteId,
      siteName,
    }),
    [
      siteId,
      activeSite,
      sites,
      sitesQuery.isPending,
      sitesQuery.isSuccess,
      sitesHasMore,
      accounts,
      statusQuery.data,
      statusQuery.isPending,
      statusQuery.isError,
      statusQuery.error,
      refetchStatus,
      settingsQuery.data,
      settingsQuery.isError,
      settingsQuery.error,
      refetchSettings,
      workItemCount,
      workQuery.refetch,
      workQuery.isPending,
      commandOpen,
      testPaymentOpen,
      openTestPayment,
      closeTestPayment,
      testPaymentSiteId,
      siteName,
    ],
  );

  return <WorkspaceContext.Provider value={value}>{children}</WorkspaceContext.Provider>;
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
  const remote = useQuery({
    queryKey: [...sitesKey, "search", q],
    enabled: !!q && q === term && q.length <= 128,
    queryFn: ({ signal }) => result(api.listSites({ query: { q, limit: 100 }, signal })),
    staleTime: 30_000,
  });
  const searching = !!term && term.length <= 128;
  const options = useMemo(() => {
    const byId = new Map(sites.map((site) => [site.client_id, site]));
    if (activeSite) byId.set(activeSite.client_id, activeSite);
    if (searching && q === term) {
      for (const site of remote.data?.data ?? []) byId.set(site.client_id, site);
    }
    return [...byId.values()];
  }, [activeSite, sites, searching, term, q, remote.data]);
  return {
    options,
    loading: searching && (term !== q || remote.isPending),
    failed: searching && term === q && remote.isError,
  };
}
