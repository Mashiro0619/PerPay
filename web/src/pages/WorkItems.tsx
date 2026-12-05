import { useEffect, useMemo, useRef, useState } from "react";
import { onlineManager, useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  ChevronRight,
  ChevronUp,
  EyeOff,
  Link2,
  RefreshCw,
  RotateCcw,
  Search,
  Send,
  ShieldAlert,
  X,
} from "lucide-react";
import { useLocation, useNavigate, useSearchParams } from "react-router";
import {
  refreshOperationalData,
  result,
  type AdminWorkItem,
  type AdminWorkItemTypeFilter,
} from "@/api/client";
import {
  workItemFilters,
  workItemSortFields,
  workItemsQuery,
  type WorkItemVisibility,
} from "@/api/workspace-queries";
import { useOptionalSystemStatus } from "@/features/system-status";
import { useCursor } from "@/lib/cursor";
import {
  exceptionExplanation,
  notificationErrorName,
} from "@/lib/detail-summary";
import { dateTime, money } from "@/lib/format";
import { label, workItemHref, workItemTitle } from "@/lib/labels";
import { useListQuery } from "@/lib/list-query";
import {
  canNavigateBackInApp,
  markReturningToAddress,
  useListReturnRestoration,
} from "@/lib/list-return";
import { actualPageAddress } from "@/lib/navigation-selection";
import { waitForOperation } from "@/lib/operation-timeout";
import { refreshFinancialRecords } from "@/lib/record-refresh";
import { cn } from "@/lib/utils";
import { useQuery } from "@/lib/workspace-query";
import { Link } from "@/navigation";
import { useWorkspace, useWorkspaceApi } from "@/workspace";
import { SiteHoverLink } from "@/components/admin/entity-hover-cards";
import {
  MobileBottomActionBar,
  MobileHeaderActions,
  MobileHeaderBack,
  MobileHeaderTitle,
  useHasMobileChrome,
  useMobileBatchBarMode,
} from "@/components/admin/mobile-chrome-context";
import { MetaRow, PageRefreshButton } from "@/components/admin/page-shell";
import { TableSearchBar } from "@/components/admin/search-bar";
import {
  SwipeActionButton,
  SwipeActionRow,
  SwipeRowGroup,
} from "@/components/admin/swipe-action-row";
import {
  DeliveryStatusPill,
  OrderStatusPill,
  StatusPill,
  WorkItemTypePill,
} from "@/components/admin/status-pill";
import { CursorPagination } from "@/components/cursor-pagination";
import { ConflictComparison } from "@/components/detail/ConflictComparison";
import { useAssociateIncome } from "@/components/detail/FinancialActions";
import {
  deliveryPhrase,
  deliveryState,
  nextAttemptLabel,
  useQuickRetryDelivery,
  useRedelivery,
} from "@/components/detail/NotificationEvidence";
import { useReminderVisibilityAction } from "@/components/detail/use-reminder-visibility";
import { useSuccessToast } from "@/components/Feedback";
import { ReasonDialog } from "@/components/ReasonDialog";
import { ErrorNotice } from "@/components/request-state";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/admin-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
import { Kbd } from "@/components/ui/kbd";
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable";
import { ScrollArea } from "@/components/ui/scroll-area";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Spinner } from "@/components/ui/spinner";
import { Tabs, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";

type Visibility = WorkItemVisibility;

function itemKey(item: Pick<AdminWorkItem, "type" | "resource_id">): string {
  return `${item.type}:${item.resource_id}`;
}

type IgnoreBatchRequest =
  | {
      mode: "all";
      type: AdminWorkItemTypeFilter;
      clientId: string | null;
      q: string;
      name: string;
      operation_id: string;
    }
  | {
      mode: "selected";
      clientId: string | null;
      items: ReadonlyArray<{
        type: AdminWorkItem["type"];
        resource_id: string;
        title: string;
      }>;
      operation_id: string;
    };

const WORK_ITEM_TABS: ReadonlyArray<readonly [AdminWorkItemTypeFilter, string]> = [
  ["ALL", "全部"],
  ["FINANCIAL_EXCEPTION", "收款异常"],
  ["LEDGER_CONFLICT", "账本冲突"],
  ["NOTIFICATION_FAILURE", "通知失败"],
];

function useInboxLayoutMode(): "split" | "stacked" | "mobile" {
  const read = (): "split" | "stacked" | "mobile" => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
      return "split";
    }
    if (window.matchMedia("(min-width: 1180px)").matches) return "split";
    if (window.matchMedia("(min-width: 768px)").matches) return "stacked";
    return "mobile";
  };
  const [mode, setMode] = useState<"split" | "stacked" | "mobile">(read);
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const splitMql = window.matchMedia("(min-width: 1180px)");
    const tabletMql = window.matchMedia("(min-width: 768px)");
    const update = () => setMode(read());
    update();
    splitMql.addEventListener("change", update);
    tabletMql.addEventListener("change", update);
    return () => {
      splitMql.removeEventListener("change", update);
      tabletMql.removeEventListener("change", update);
    };
  }, []);
  return mode;
}

export default function WorkItems() {
  const api = useWorkspaceApi();
  const { clientId: workspaceClientId } = useWorkspace();
  const sharedStatus = useOptionalSystemStatus();
  const location = useLocation();
  const routerNavigate = useNavigate();
  const hasMobileChrome = useHasMobileChrome();
  const [search, setSearch] = useSearchParams();
  const successToast = useSuccessToast();
  const queueHostRef = useRef<HTMLDivElement | null>(null);
  const inspectorHostRef = useRef<HTMLDivElement | null>(null);
  const stackedInspectorRef = useRef<HTMLDivElement | null>(null);
  const queueViewportRef = useRef<HTMLElement | null>(null);
  const inspectorViewportRef = useRef<HTMLElement | null>(null);

  const { type, visibility } = workItemFilters(search, workspaceClientId);
  const selectedParam = search.get("selected");

  const pagination = useCursor();
  const sortFields = workItemSortFields(visibility);
  const listControl = useListQuery(
    sortFields,
    visibility === "IGNORED" ? "ignored_at" : "priority",
    "desc",
  );

  const query = useQuery(
    workItemsQuery(workspaceClientId, listControl, pagination.cursor, type, visibility),
  );
  const items = query.data?.data ?? [];

  const [activeKey, setActiveKey] = useState<string | null>(selectedParam);
  const pushedMobileDetailRef = useRef(false);
  const [checkedKeys, setCheckedKeys] = useState<Set<string>>(() => new Set());
  const [keywordDraft, setKeywordDraft] = useState(listControl.query.q);
  const [batchRequest, setBatchRequest] = useState<IgnoreBatchRequest | null>(null);
  const layoutMode = useInboxLayoutMode();
  const mobileDetailOpen = layoutMode === "mobile" && Boolean(selectedParam);

  // Sync ScrollArea viewport DOM elements for desktop/tablet inner scroll restoration.
  useEffect(() => {
    queueViewportRef.current =
      queueHostRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]') ?? null;
    inspectorViewportRef.current =
      inspectorHostRef.current?.querySelector<HTMLElement>('[data-slot="scroll-area-viewport"]') ??
      null;
  });

  const scrollContainers = useMemo(
    () => ({ queue: queueViewportRef, inspector: inspectorViewportRef }),
    [],
  );
  const baseFilterSignature = useMemo(() => {
    const next = new URLSearchParams(search);
    next.delete("selected");
    return `${location.pathname}?${next.toString()}`;
  }, [location.pathname, search]);

  const { recordAttrs, rememberBeforeLeave, clearRecent } = useListReturnRestoration<{
    activeKey?: string | null;
  }>({
    ready: Boolean(query.data) && !query.isPlaceholderData && !mobileDetailOpen,
    scrollContainers,
    recordContainerKey: layoutMode === "mobile" ? undefined : "queue",
    filterSignature: baseFilterSignature,
    onRestoreUiState: (state) => {
      if (typeof state.activeKey === "string" && state.activeKey) {
        setActiveKey(state.activeKey);
      }
    },
  });

  useEffect(() => {
    if (!selectedParam) {
      pushedMobileDetailRef.current = false;
    }
  }, [selectedParam]);

  useEffect(() => {
    setKeywordDraft(listControl.query.q);
  }, [listControl.query.q]);

  useEffect(() => {
    setCheckedKeys(new Set());
  }, [pagination.page, pagination.cursor, workspaceClientId]);

  function openMobileDetail(key: string) {
    const matched = items.find((i) => itemKey(i) === key);
    rememberBeforeLeave(key, { activeKey: key }, matched ? workItemTitle(matched) : undefined);
    setActiveKey(key);
    pushedMobileDetailRef.current = true;
    setSearch(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("selected", key);
        return next;
      },
      { replace: false },
    );
  }

  function closeMobileDetail() {
    const nextParams = new URLSearchParams(search);
    nextParams.delete("selected");
    const queueSearch = nextParams.toString();
    markReturningToAddress(
      actualPageAddress({
        pathname: location.pathname,
        search: queueSearch ? `?${queueSearch}` : "",
      }),
    );
    if (pushedMobileDetailRef.current || canNavigateBackInApp(location.key)) {
      pushedMobileDetailRef.current = false;
      void routerNavigate(-1);
      return;
    }
    setSearch(nextParams, { replace: true, state: { listReturnRestore: true } });
  }

  function selectItemKey(key: string) {
    setActiveKey(key);
    // Sync ?selected= across mobile, tablet, and desktop so returning from any full detail page restores selection.
    if (selectedParam !== key) {
      setSearch(
        (prev) => {
          const next = new URLSearchParams(prev);
          next.set("selected", key);
          return next;
        },
        { replace: true },
      );
    }
    if (layoutMode === "stacked" && stackedInspectorRef.current) {
      const rect = stackedInspectorRef.current.getBoundingClientRect();
      if (rect.top > window.innerHeight * 0.72) {
        stackedInspectorRef.current.scrollIntoView({ behavior: "smooth", block: "start" });
      }
    }
  }

  useEffect(() => {
    if (selectedParam && items.some((i) => itemKey(i) === selectedParam)) {
      setActiveKey(selectedParam);
    }
  }, [items, selectedParam]);

  useEffect(() => {
    if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
    if (items.length === 0) {
      setActiveKey(null);
      return;
    }
    if (!activeKey || !items.some((i) => itemKey(i) === activeKey)) {
      if (selectedParam && items.some((i) => itemKey(i) === selectedParam)) {
        setActiveKey(selectedParam);
      } else {
        setActiveKey(itemKey(items[0]!));
      }
    }
  }, [items, activeKey, selectedParam]);

  const activeIndex = useMemo(() => {
    if (items.length === 0) return -1;
    const found = items.findIndex((i) => itemKey(i) === activeKey);
    return found >= 0 ? found : 0;
  }, [items, activeKey]);

  const activeItem = activeIndex >= 0 ? (items[activeIndex] ?? null) : null;

  function stepSelection(delta: -1 | 1) {
    if (items.length === 0) return;
    const base = activeIndex >= 0 ? activeIndex : 0;
    const nextIdx = Math.max(0, Math.min(items.length - 1, base + delta));
    const target = items[nextIdx];
    if (!target) return;
    const key = itemKey(target);
    selectItemKey(key);
    requestAnimationFrame(() => {
      const escaped =
        typeof CSS !== "undefined" && typeof CSS.escape === "function"
          ? CSS.escape(key)
          : key.replace(/["\\]/g, "\\$&");
      document
        .querySelector<HTMLElement>(`[data-work-item-key="${escaped}"]`)
        ?.scrollIntoView?.({ block: "nearest" });
    });
  }

  const stepSelectionRef = useRef(stepSelection);
  stepSelectionRef.current = stepSelection;
  const hasMultipleItems = items.length > 1;

  useEffect(() => {
    if (!hasMultipleItems) return;
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }
      const lower = event.key.toLowerCase();
      if (lower !== "j" && lower !== "k") return;
      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.tagName === "SELECT" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (document.querySelector('[role="dialog"], [role="alertdialog"]')) return;
      event.preventDefault();
      stepSelectionRef.current(lower === "j" ? 1 : -1);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [hasMultipleItems]);

  const globalCounts =
    !workspaceClientId &&
    visibility === "ACTIVE" &&
    !sharedStatus?.checking &&
    !sharedStatus?.unavailable
      ? sharedStatus?.status.data?.data.work_items
      : undefined;

  function tabBadgeCount(tabValue: AdminWorkItemTypeFilter): number | null {
    if (!globalCounts) return null;
    switch (tabValue) {
      case "ALL":
        return globalCounts.total;
      case "FINANCIAL_EXCEPTION":
        return globalCounts.financial_exceptions;
      case "LEDGER_CONFLICT":
        return globalCounts.ledger_conflicts;
      case "NOTIFICATION_FAILURE":
        return globalCounts.notification_failures;
      default:
        return null;
    }
  }

  const selectedItems = useMemo(
    () => items.filter((i) => checkedKeys.has(itemKey(i))),
    [items, checkedKeys],
  );

  const ignoreMutation = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async (input: IgnoreBatchRequest) => {
      if (!onlineManager.isOnline() || !navigator.onLine) {
        throw new Error("网络已断开，无法提交操作。");
      }
      const controller = new AbortController();
      return waitForOperation(controller, async (signal) => {
        if (input.mode === "selected") {
          return result(
            api.ignoreSelectedAdministratorWorkItems({
              signal,
              body: {
                operation_id: input.operation_id,
                ...(input.clientId ? { api_client_id: input.clientId } : {}),
                items: input.items.map((entry) => ({
                  type: entry.type,
                  resource_id: entry.resource_id,
                })),
              },
            }),
          );
        }
        return result(
          api.ignoreAllAdministratorWorkItems({
            signal,
            body: {
              operation_id: input.operation_id,
              type: input.type,
              ...(input.clientId ? { api_client_id: input.clientId } : {}),
              ...(input.q ? { q: input.q } : {}),
            },
          }),
        );
      });
    },
    onSuccess: ({ data }, input) => {
      void refreshOperationalData();
      setBatchRequest(null);
      setCheckedKeys(new Set());
      successToast(
        input.mode === "selected"
          ? `已忽略 ${data.ignored_count} 条提醒`
          : `已忽略当前筛选下的 ${data.ignored_count} 条提醒`,
      );
    },
  });

  function switchFilter(nextType: AdminWorkItemTypeFilter, nextVis: Visibility) {
    setCheckedKeys(new Set());
    setSearch(
      (prev) => {
        const next = new URLSearchParams(prev);
        next.set("type", nextType);
        if (nextVis === "IGNORED") next.set("visibility", "IGNORED");
        else next.delete("visibility");
        next.delete("cursor");
        next.delete("page");
        next.delete("selected");
        return next;
      },
      { replace: true },
    );
  }

  function applyKeyword(q: string) {
    setCheckedKeys(new Set());
    listControl.setKeyword(q.trim());
  }

  const availableTabs = WORK_ITEM_TABS.filter(
    ([val]) => !workspaceClientId || val !== "LEDGER_CONFLICT",
  );
  const compactMobileDetail = layoutMode === "mobile" && mobileDetailOpen && Boolean(activeItem);
  const showBatchBar = selectedItems.length > 0 && visibility === "ACTIVE" && !compactMobileDetail;
  useMobileBatchBarMode(showBatchBar);

  return (
    <div
      className={cn(
        "mx-auto flex w-full max-w-7xl min-w-0 flex-1 flex-col gap-4 px-4 py-4 md:py-5 lg:px-8",
        showBatchBar && "pb-24 md:pb-20",
      )}
    >
      {compactMobileDetail && activeItem ? (
        <>
          <MobileHeaderBack label="返回待办队列" onBack={closeMobileDetail} />
          <MobileHeaderTitle
            title="待办详情"
            badgeKey={`${activeIndex + 1}/${items.length}`}
            badge={
              <span className="shrink-0 rounded-full bg-muted px-2 py-0.5 text-[11px] font-medium text-muted-foreground tabular-nums">
                {activeIndex + 1} / {items.length}
              </span>
            }
          />
          <MobileHeaderActions>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="上一条待办"
              disabled={activeIndex <= 0}
              onClick={() => stepSelection(-1)}
            >
              <ChevronUp aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="下一条待办"
              disabled={activeIndex >= items.length - 1}
              onClick={() => stepSelection(1)}
            >
              <ChevronDown aria-hidden="true" />
            </Button>
          </MobileHeaderActions>
        </>
      ) : (
        <MobileHeaderActions>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            aria-label="刷新待办"
            title="刷新"
            disabled={query.isFetching}
            onClick={() => {
              clearRecent();
              void query.refetch();
            }}
          >
            <RefreshCw
              aria-hidden="true"
              className={cn(query.isFetching && "animate-spin")}
            />
          </Button>
        </MobileHeaderActions>
      )}

      {/* Top Inbox Header & Filter Strip (hidden on mobile when inspecting a single item) */}
      {!compactMobileDetail && (
      <div className="flex flex-wrap items-center justify-between gap-2.5 md:gap-3">
        <div className="flex min-w-0 items-center gap-3">
          <h1 className="text-xl font-semibold tracking-tight max-md:sr-only">
            {workspaceClientId ? "本站待办事项" : "待办收件箱"}
          </h1>
          <ToggleGroup
            value={[visibility]}
            onValueChange={(vals) => {
              const next = vals[0] as Visibility | undefined;
              if (next) switchFilter(type, next);
            }}
            variant="outline"
            size="sm"
            spacing={0}
          >
            <ToggleGroupItem value="ACTIVE">待处理</ToggleGroupItem>
            <ToggleGroupItem value="IGNORED">已忽略</ToggleGroupItem>
          </ToggleGroup>
        </div>

        <div data-page-header-actions="" className="flex flex-wrap items-center gap-2">
          {items.length > 0 && visibility === "ACTIVE" && selectedItems.length === 0 && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() =>
                setBatchRequest({
                  mode: "all",
                  type,
                  clientId: workspaceClientId,
                  q: listControl.query.q,
                  name: availableTabs.find(([v]) => v === type)?.[1] ?? "全部",
                  operation_id: crypto.randomUUID(),
                })
              }
            >
              <EyeOff data-icon="inline-start" />
              <span className="md:hidden">全部忽略</span>
              <span className="hidden md:inline">全部标为忽略</span>
            </Button>
          )}
          <div className="hidden md:block">
            <PageRefreshButton
              busy={query.isFetching}
              onClick={() => {
                clearRecent();
                void query.refetch();
              }}
            />
          </div>
        </div>
      </div>
      )}

      {/* Category Tabs + Search Row */}
      <div className={cn("flex flex-wrap items-center justify-between gap-3", compactMobileDetail && "hidden")}>
        <Tabs
          value={type}
          onValueChange={(val) => switchFilter(val as AdminWorkItemTypeFilter, visibility)}
          className="mobile-tabs-scroll"
        >
          <TabsList>
            {availableTabs.map(([val, name]) => {
              const badgeCount = tabBadgeCount(val);
              return (
                <TabsTrigger key={val} value={val} className="gap-1.5">
                  <span>{name}</span>
                  {badgeCount !== null && badgeCount > 0 && (
                    <span className="rounded-full bg-foreground/10 px-1.5 py-0 text-[11px] font-medium text-foreground/85 tabular-nums">
                      {badgeCount}
                    </span>
                  )}
                </TabsTrigger>
              );
            })}
          </TabsList>
        </Tabs>

        <TableSearchBar
          value={keywordDraft}
          committedValue={listControl.query.q}
          placeholder="搜索单号、流水号或原因…"
          onChange={setKeywordDraft}
          onSubmit={applyKeyword}
          onClear={() => {
            setKeywordDraft("");
            applyKeyword("");
          }}
        />
      </div>

      <ErrorNotice error={query.error} retry={() => void query.refetch()} />

      {/* Linear-style Resizable Master-Detail Split View */}
      {query.isPending ? (
        <div className="grid min-h-[24rem] grid-cols-1 gap-4 lg:min-h-[30rem] lg:grid-cols-[24rem_1fr]">
          <Skeleton className="h-full min-h-80 rounded-xl lg:min-h-96" />
          <Skeleton className="hidden h-full min-h-96 rounded-xl lg:block" />
        </div>
      ) : query.isError && items.length === 0 ? null : items.length === 0 ? (() => {
        const isIgnoredView = visibility === "IGNORED";
        const hasSearch = Boolean(listControl.query.q);
        const otherTabsHaveWork =
          !isIgnoredView &&
          !hasSearch &&
          type !== "ALL" &&
          (globalCounts?.total ?? 0) > 0;
        const isSingleCategoryEmpty =
          !isIgnoredView && !hasSearch && type !== "ALL";
        return (
          <Card className="flex min-h-[26rem] items-center justify-center">
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  {isIgnoredView ? (
                    <EyeOff className="text-muted-foreground" />
                  ) : hasSearch ? (
                    <Search className="text-muted-foreground" />
                  ) : otherTabsHaveWork ? (
                    <CheckCircle2 className="text-muted-foreground" />
                  ) : (
                    <CheckCircle2 className="text-emerald-600 dark:text-emerald-400" />
                  )}
                </EmptyMedia>
                <EmptyTitle>
                  {isIgnoredView
                    ? hasSearch
                      ? "未找到匹配的已忽略提醒"
                      : "没有已忽略的提醒"
                    : hasSearch
                      ? "未找到匹配的待办事项"
                      : isSingleCategoryEmpty
                        ? "当前分类暂无待处理事项"
                        : "收件箱已全部清空"}
                </EmptyTitle>
                <EmptyDescription>
                  {isIgnoredView
                    ? hasSearch
                      ? "请尝试调整或清空搜索关键词。"
                      : "被手动忽略的异常或失败通知会收纳在这里，可随时恢复。"
                    : hasSearch
                      ? "请尝试缩短关键词或清空搜索后重试。"
                      : otherTabsHaveWork
                        ? `其他分类仍有 ${globalCounts!.total} 项待处理提醒需要关注。`
                        : "所有支付宝入账对账与商户异步回调均运行正常，无需人工介入。"}
                </EmptyDescription>
              </EmptyHeader>
              {(hasSearch || otherTabsHaveWork) && (
                <EmptyContent>
                  {hasSearch ? (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        setKeywordDraft("");
                        applyKeyword("");
                      }}
                    >
                      清空搜索
                    </Button>
                  ) : (
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      onClick={() => switchFilter("ALL", "ACTIVE")}
                    >
                      查看全部待办
                    </Button>
                  )}
                </EmptyContent>
              )}
            </Empty>
          </Card>
        );
      })() : (() => {
        const showSelection = visibility === "ACTIVE";
        const queueHeader = (
          <div className="flex min-w-0 items-center justify-between gap-2 border-b bg-muted/20 px-3.5 py-2 text-xs text-muted-foreground">
            {showSelection ? (
              <label className="inline-flex shrink-0 cursor-pointer items-center gap-2 whitespace-nowrap">
                <Checkbox
                  checked={items.length > 0 && selectedItems.length === items.length}
                  indeterminate={
                    selectedItems.length > 0 && selectedItems.length < items.length
                  }
                  onCheckedChange={(checked) => {
                    if (checked) {
                      setCheckedKeys(new Set(items.map(itemKey)));
                    } else {
                      setCheckedKeys(new Set());
                    }
                  }}
                />
                <span>全选本页 ({items.length})</span>
              </label>
            ) : (
              <span className="tabular-nums">本页 {items.length} 条已忽略提醒</span>
            )}
            <span className="hidden items-center gap-1 text-[11px] text-muted-foreground xl:inline-flex">
              <Kbd>J</Kbd>
              <Kbd>K</Kbd>
              <span>切换</span>
            </span>
          </div>
        );

        const queueList = (
          <div
            role="region"
            aria-label="待办事项队列"
            data-work-items-queue
            onKeyDown={(e) => {
              if (e.key !== "ArrowDown" && e.key !== "ArrowUp") return;
              e.preventDefault();
              const curIdx = items.findIndex(
                (i) => activeItem && itemKey(i) === itemKey(activeItem),
              );
              const nextIdx =
                e.key === "ArrowDown"
                  ? Math.min(items.length - 1, curIdx + 1)
                  : Math.max(0, curIdx - 1);
              const target = items[nextIdx];
              if (target) selectItemKey(itemKey(target));
            }}
            className="flex min-w-0 flex-col divide-y outline-none"
          >
            <SwipeRowGroup className="flex min-w-0 flex-col divide-y">
            {items.map((item) => {
              const key = itemKey(item);
              const titleText = workItemTitle(item);
              const isSelected = activeItem ? itemKey(activeItem) === key : false;
              const isChecked = checkedKeys.has(key);
              const enableSwipe =
                layoutMode === "mobile" && checkedKeys.size === 0 && visibility === "ACTIVE" && !item.ended;
              const rowBody = (
                <div
                  data-work-item-key={key}
                  data-selected={isSelected ? "true" : "false"}
                  {...recordAttrs(key)}
                  className={cn(
                    "relative flex min-w-0 items-start gap-3 bg-card px-3.5 py-3 transition-[background-color,box-shadow] duration-(--motion-fast) ease-(--motion-ease-move)",
                    layoutMode !== "mobile" && isSelected
                      ? "bg-muted/55 shadow-[inset_2px_0_0_0_var(--foreground)]"
                      : "hover:bg-muted/35",
                  )}
                >
                  {showSelection && (
                    <div className="shrink-0 pt-0.5">
                      <Checkbox
                        aria-label={`选择待办：${titleText}`}
                        checked={isChecked}
                        onCheckedChange={(checked) => {
                          setCheckedKeys((prev) => {
                            const next = new Set(prev);
                            if (checked) next.add(key);
                            else next.delete(key);
                            return next;
                          });
                        }}
                      />
                    </div>
                  )}
                  <Button
                    type="button"
                    variant="ghost"
                    aria-pressed={layoutMode !== "mobile" ? isSelected : undefined}
                    onClick={() => {
                      if (layoutMode === "mobile") {
                        openMobileDetail(key);
                      } else {
                        selectItemKey(key);
                      }
                    }}
                    className="flex h-auto min-w-0 flex-1 flex-col items-stretch justify-start gap-1 rounded-sm p-0 text-left font-normal whitespace-normal hover:bg-transparent dark:hover:bg-transparent"
                  >
                    <div className="flex min-w-0 items-center justify-between gap-2">
                      <WorkItemTypePill type={item.type} />
                      <span className="inline-flex shrink-0 items-center gap-1 text-[11px] whitespace-nowrap text-muted-foreground tabular-nums">
                        {dateTime(item.created_at).slice(5)}
                        {layoutMode === "mobile" && (
                          <ChevronRight className="size-3.5 text-muted-foreground/45" aria-hidden="true" />
                        )}
                      </span>
                    </div>
                    <div className="truncate text-sm font-medium text-foreground">
                      {titleText}
                    </div>
                    <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground">
                      {item.order_summary && (
                        <span className="shrink-0 font-medium text-foreground tabular-nums">
                          {money(item.order_summary.payable_amount_cents)}
                        </span>
                      )}
                      {!workspaceClientId && item.order_summary?.site_name && (
                        <span className="max-w-32 truncate">
                          {item.order_summary.site_name}
                        </span>
                      )}
                      {item.order_summary?.merchant_order_no && (
                        <span className="max-w-44 truncate font-mono text-[11px]">
                          #{item.order_summary.merchant_order_no}
                        </span>
                      )}
                      {!item.order_summary && item.ledger_entry_id && (
                        <span className="max-w-44 truncate font-mono text-[11px]">
                          流水 {item.ledger_entry_id.slice(0, 12)}…
                        </span>
                      )}
                      {!item.order_summary && !item.ledger_entry_id && item.provider_account_key && (
                        <span className="max-w-44 truncate font-mono text-[11px]">
                          账号 {item.provider_account_key}
                        </span>
                      )}
                      {item.type === "NOTIFICATION_FAILURE" &&
                        "last_error_code" in item &&
                        item.last_error_code && (
                          <span className="max-w-48 truncate text-destructive dark:text-red-300">
                            {notificationErrorName(String(item.last_error_code))}
                          </span>
                        )}
                    </div>
                  </Button>
                </div>
              );

              if (layoutMode !== "mobile") {
                return <div key={key}>{rowBody}</div>;
              }
              return (
                <SwipeActionRow
                  key={key}
                  disabled={!enableSwipe}
                  actionsLabel={`${titleText} 快捷操作`}
                  actions={
                    enableSwipe ? (
                      <>
                        <SwipeActionButton
                          tone="warning"
                          aria-label={`忽略待办：${titleText}`}
                          onClick={() =>
                            setBatchRequest({
                              mode: "selected",
                              clientId: workspaceClientId,
                              items: [
                                {
                                  type: item.type,
                                  resource_id: item.resource_id,
                                  title: titleText,
                                },
                              ],
                              operation_id: crypto.randomUUID(),
                            })
                          }
                        >
                          <EyeOff aria-hidden="true" />
                          忽略
                        </SwipeActionButton>
                        <SwipeActionButton
                          tone="primary"
                          aria-label={`处理待办：${titleText}`}
                          onClick={() => openMobileDetail(key)}
                        >
                          <ChevronRight aria-hidden="true" />
                          处理
                        </SwipeActionButton>
                      </>
                    ) : null
                  }
                >
                  {rowBody}
                </SwipeActionRow>
              );
            })}
            </SwipeRowGroup>
          </div>
        );

        const queueFooter = (
          <div className="border-t bg-muted/15 px-3 py-2">
            <CursorPagination
              previousLabel={pagination.previousLabel}
              page={pagination.page}
              count={items.length}
              hasNext={Boolean(query.data?.page.next_cursor)}
              pending={query.isFetching}
              onPrevious={pagination.previous}
              onNext={() => pagination.next(query.data?.page.next_cursor)}
            />
          </div>
        );

        if (layoutMode === "mobile") {
          return mobileDetailOpen && activeItem ? (
            <div className="flex min-w-0 flex-col">
              {!hasMobileChrome && (
                <div className="mb-3 flex items-center justify-between rounded-xl border bg-muted/20 px-3 py-2">
                  <Button
                    type="button"
                    variant="ghost"
                    size="sm"
                    onClick={closeMobileDetail}
                  >
                    <ArrowLeft data-icon="inline-start" />
                    返回待办队列
                  </Button>
                  <div className="flex items-center gap-2">
                    <span className="text-xs text-muted-foreground tabular-nums">
                      {activeIndex + 1} / {items.length}
                    </span>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="上一条待办"
                      disabled={activeIndex <= 0}
                      onClick={() => stepSelection(-1)}
                    >
                      <ChevronUp />
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon"
                      aria-label="下一条待办"
                      disabled={activeIndex >= items.length - 1}
                      onClick={() => stepSelection(1)}
                    >
                      <ChevronDown />
                    </Button>
                  </div>
                </div>
              )}
              <div key={itemKey(activeItem)} className="admin-panel-enter min-w-0">
                <WorkItemLiveInspector
                  item={activeItem}
                  visibility={visibility}
                  mobileFullScreen
                  onNavigateOut={() =>
                    rememberBeforeLeave(
                      itemKey(activeItem),
                      { activeKey: itemKey(activeItem) },
                      workItemTitle(activeItem),
                    )
                  }
                />
              </div>
            </div>
          ) : (
            <div className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card">
              {queueHeader}
              {queueList}
              {queueFooter}
            </div>
          );
        }

        if (layoutMode === "stacked") {
          return (
            <div className="flex min-w-0 flex-col gap-4">
              <div
                ref={queueHostRef}
                className="flex min-w-0 flex-col overflow-hidden rounded-xl border bg-card"
              >
                {queueHeader}
                <ScrollArea className="h-96">{queueList}</ScrollArea>
                {queueFooter}
              </div>
              {activeItem && (
                <div
                  ref={stackedInspectorRef}
                  key={itemKey(activeItem)}
                  className="admin-panel-enter min-w-0 overflow-hidden rounded-xl border bg-card p-5 shadow-[0_1px_2px_0_oklch(0_0_0/4%)] dark:shadow-none"
                >
                  <WorkItemLiveInspector
                    item={activeItem}
                    visibility={visibility}
                    onNavigateOut={() =>
                      rememberBeforeLeave(
                        itemKey(activeItem),
                        { activeKey: itemKey(activeItem) },
                        workItemTitle(activeItem),
                      )
                    }
                  />
                </div>
              )}
            </div>
          );
        }

        return (
          <div className="h-[calc(100dvh-13.5rem)] min-h-[30rem] max-h-[50rem] min-w-0 overflow-hidden rounded-xl border bg-card">
            <ResizablePanelGroup orientation="horizontal" className="h-full min-h-0 w-full">
              {/* Left Triage Queue */}
              <ResizablePanel
                defaultSize={38}
                minSize={28}
                className="flex min-h-0 min-w-0 flex-col"
              >
                {queueHeader}
                <div ref={queueHostRef} className="flex min-h-0 flex-1 flex-col">
                  <ScrollArea className="min-h-0 flex-1">{queueList}</ScrollArea>
                </div>
                {queueFooter}
              </ResizablePanel>

              <ResizableHandle withHandle />

              {/* Right Live Resolution Workspace */}
              <ResizablePanel
                defaultSize={62}
                minSize={40}
                className="flex min-h-0 min-w-0 flex-col bg-background"
              >
                {activeItem ? (
                  <>
                    <div ref={inspectorHostRef} className="flex min-h-0 flex-1 flex-col">
                      <ScrollArea className="min-h-0 flex-1">
                        <div key={itemKey(activeItem)} className="admin-panel-enter min-w-0 p-6">
                          <WorkItemLiveInspector
                            item={activeItem}
                            visibility={visibility}
                            onNavigateOut={() =>
                              rememberBeforeLeave(
                                itemKey(activeItem),
                                { activeKey: itemKey(activeItem) },
                                workItemTitle(activeItem),
                              )
                            }
                          />
                        </div>
                      </ScrollArea>
                    </div>
                    <div className="flex items-center justify-between gap-3 border-t bg-muted/15 px-5 py-2 text-xs text-muted-foreground">
                      <span className="tabular-nums">
                        当前第 {activeIndex + 1} / {items.length} 条
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={activeIndex <= 0}
                          onClick={() => stepSelection(-1)}
                        >
                          <ChevronUp data-icon="inline-start" />
                          上一条
                        </Button>
                        <Button
                          type="button"
                          variant="outline"
                          size="xs"
                          disabled={activeIndex >= items.length - 1}
                          onClick={() => stepSelection(1)}
                        >
                          下一条
                          <ChevronDown data-icon="inline-end" />
                        </Button>
                      </div>
                    </div>
                  </>
                ) : null}
              </ResizablePanel>
            </ResizablePanelGroup>
          </div>
        );
      })()}

      {/* Docked Batch Action Bar (replaces bottom nav cleanly on mobile; floats centered on md+) */}
      {showBatchBar && (
        <div
          role="region"
          aria-label="已选待办批量操作"
          data-batch-action-bar
          className="fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-2 border-t bg-popover/95 px-4 pt-2.5 pb-[calc(0.625rem+env(safe-area-inset-bottom))] text-sm text-popover-foreground shadow-[0_-4px_16px_rgb(0_0_0/0.12)] backdrop-blur supports-backdrop-filter:bg-popover/90 md:inset-x-auto md:bottom-5 md:left-1/2 md:w-fit md:-translate-x-1/2 md:gap-4 md:rounded-xl md:border md:px-3.5 md:py-2 md:shadow-lg md:ring-1 md:ring-foreground/10"
        >
          <span className="shrink-0 text-xs font-medium tabular-nums md:text-sm">
            已选 {selectedItems.length} 项
          </span>
          <div className="flex shrink-0 items-center gap-1.5">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="max-md:h-9 max-md:px-2.5"
              onClick={() => setCheckedKeys(new Set())}
            >
              <X data-icon="inline-start" aria-hidden="true" />
              <span className="md:hidden">取消</span>
              <span className="hidden md:inline">取消选择</span>
            </Button>
            <Button
              type="button"
              variant="default"
              size="sm"
              className="max-md:h-9 max-md:px-3"
              onClick={() =>
                setBatchRequest({
                  mode: "selected",
                  clientId: workspaceClientId,
                  items: selectedItems.map((entry) => ({
                    type: entry.type,
                    resource_id: entry.resource_id,
                    title: workItemTitle(entry),
                  })),
                  operation_id: crypto.randomUUID(),
                })
              }
            >
              <EyeOff data-icon="inline-start" aria-hidden="true" />
              忽略已选 ({selectedItems.length})
            </Button>
          </div>
        </div>
      )}

      {/* Batch Ignore Confirmation Dialog */}
      <AlertDialog
        open={Boolean(batchRequest)}
        onOpenChange={(open) => {
          if (!open && !ignoreMutation.isPending) setBatchRequest(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {batchRequest?.mode === "all"
                ? batchRequest.q
                  ? `忽略「${batchRequest.name}」中匹配「${batchRequest.q}」的全部提醒？`
                  : `忽略「${batchRequest.name}」下的全部提醒？`
                : `忽略已选的 ${batchRequest?.items.length ?? 0} 条提醒？`}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {batchRequest?.mode === "all" && batchRequest.q
                ? `仅忽略当前分类下包含关键词「${batchRequest.q}」的待处理提醒，不会删除底层交易或停止后台自动重试；后续可随时在「已忽略」中恢复。`
                : "忽略后这些事项将从待办收件箱移入「已忽略」，不会删除底层交易或停止后台自动重试；后续可随时在「已忽略」中恢复。"}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ErrorNotice error={ignoreMutation.error} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={ignoreMutation.isPending}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant="destructive"
              disabled={ignoreMutation.isPending}
              onClick={() => {
                if (batchRequest) ignoreMutation.mutate(batchRequest);
              }}
            >
              {ignoreMutation.isPending && <Spinner data-icon="inline-start" />}
              确认忽略
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function WorkItemLiveInspector({
  item,
  visibility,
  mobileFullScreen = false,
  onNavigateOut,
}: {
  item: AdminWorkItem;
  visibility: Visibility;
  mobileFullScreen?: boolean;
  onNavigateOut?: () => void;
}) {
  const fullHref = workItemHref(item);
  const isIgnored = Boolean(item.ignored_at) || visibility === "IGNORED";
  const reminderToggle = useReminderVisibilityAction({
    type: item.type,
    resourceId: item.resource_id,
    ignored: isIgnored,
    enabled: !item.ended,
    onRefresh: () => void refreshOperationalData(),
  });
  const isRestoreAction = Boolean(
    reminderToggle.action?.label.includes("恢复"),
  );

  return (
    <div className="flex min-w-0 flex-col gap-5">
      {/* Inspector Header & Primary Actions */}
      <div className="flex min-w-0 flex-wrap items-start justify-between gap-3">
        <div className="flex min-w-0 flex-col gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <WorkItemTypePill type={item.type} />
            {item.ended ? (
              <StatusPill tone="neutral">已结束</StatusPill>
            ) : isIgnored ? (
              <StatusPill tone="neutral">已忽略提醒</StatusPill>
            ) : (
              <StatusPill tone="warning">待处理</StatusPill>
            )}
          </div>
          <h2 className="text-lg font-semibold tracking-tight wrap-anywhere text-foreground">
            {workItemTitle(item)}
          </h2>
          <p className="text-xs text-muted-foreground tabular-nums">
            产生时间：{dateTime(item.created_at)}
            {item.ignored_at ? ` · 忽略于 ${dateTime(item.ignored_at)}` : ""}
          </p>
        </div>

        <div
          data-page-header-actions=""
          className={cn(
            "flex flex-wrap items-center gap-2",
            mobileFullScreen && "hidden md:flex",
          )}
        >
          {reminderToggle.action && (
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={reminderToggle.action.disabled}
              onClick={(e) => reminderToggle.action?.onSelect?.(e.currentTarget)}
            >
              {reminderToggle.action.disabled ? (
                <Spinner data-icon="inline-start" />
              ) : isRestoreAction ? (
                <RotateCcw data-icon="inline-start" />
              ) : (
                <EyeOff data-icon="inline-start" />
              )}
              {reminderToggle.action.label}
            </Button>
          )}
          <Link
            to={fullHref}
            onClick={onNavigateOut}
            className={buttonVariants({ variant: "ghost", size: "sm" })}
          >
            完整单据页
            <ArrowRight data-icon="inline-end" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {mobileFullScreen && (
        <MobileBottomActionBar aria-label="待办快捷操作">
          {reminderToggle.action && (
            <Button
              type="button"
              variant="outline"
              className="flex-1"
              disabled={reminderToggle.action.disabled}
              onClick={(e) => reminderToggle.action?.onSelect?.(e.currentTarget)}
            >
              {reminderToggle.action.disabled ? (
                <Spinner data-icon="inline-start" />
              ) : isRestoreAction ? (
                <RotateCcw data-icon="inline-start" />
              ) : (
                <EyeOff data-icon="inline-start" />
              )}
              {reminderToggle.action.label}
            </Button>
          )}
          <Link
            to={fullHref}
            onClick={onNavigateOut}
            className={cn(
              buttonVariants({ variant: reminderToggle.action ? "secondary" : "default" }),
              "min-h-10 flex-1",
            )}
          >
            完整单据页
            <ArrowRight data-icon="inline-end" aria-hidden="true" />
          </Link>
        </MobileBottomActionBar>
      )}

      <Separator />

      {/* Type-Specific Live Evidence & One-Click Resolution */}
      {item.type === "FINANCIAL_EXCEPTION" && (
        <ExceptionLivePane exceptionId={item.resource_id} />
      )}
      {item.type === "LEDGER_CONFLICT" && (
        <ConflictLivePane conflictId={item.resource_id} />
      )}
      {item.type === "NOTIFICATION_FAILURE" && (
        <NotificationLivePane deliveryId={item.resource_id} item={item} />
      )}
    </div>
  );
}

function ExceptionLivePane({ exceptionId }: { exceptionId: string }) {
  const api = useWorkspaceApi();
  const detailQuery = useQuery({
    queryKey: ["exception", exceptionId],
    queryFn: ({ signal }) =>
      result(api.getFinancialException({ path: { exceptionId }, signal })),
  });
  const exception = detailQuery.data?.data;

  const orderQuery = useQuery({
    queryKey: ["order", exception?.order_id],
    enabled: Boolean(exception?.order_id),
    queryFn: ({ signal }) =>
      result(api.getAdministratorOrder({ path: { orderId: exception!.order_id! }, signal })),
  });
  const ledgerQuery = useQuery({
    queryKey: ["administrator-ledger-detail", exception?.ledger_entry_id],
    enabled: Boolean(exception?.ledger_entry_id),
    queryFn: ({ signal }) =>
      result(
        api.getAdministratorLedgerEntry({
          path: { ledgerEntryId: exception!.ledger_entry_id! },
          signal,
        }),
      ),
  });

  const order = orderQuery.data?.data;
  const ledger = ledgerQuery.data?.data;
  const ledgerSummary = exception?.context?.ledger_entry_summary;
  const retired = exception
    ? ["UNMATCHED_DEBIT", "UNLINKED_REFUND"].includes(exception.exception_type)
    : false;
  const isReversedConflict =
    exception?.exception_type === "RECONCILIATION_CONFLICT" &&
    exception.details.reason === "settlement_reversed";
  const orderEligible =
    !exception?.order_id ||
    order?.payment.status === "UNPAID" ||
    (order?.payment.status === "DISPUTED" &&
      !order.refund_mark.marked &&
      order.refund.status === "NONE");
  const ledgerEligible =
    !exception?.ledger_entry_id ||
    isReversedConflict ||
    (ledger
      ? ledger.direction === "CREDIT" &&
        ledger.content_consistent &&
        ledger.active_match_count === 0 &&
        ledger.amount_cents !== null &&
        ledger.sources.some(
          (src) =>
            src.direction === "CREDIT" &&
            ["UNALLOCATED", "CANDIDATE", "CONFLICT"].includes(src.state),
        )
      : Boolean(ledgerSummary && ledgerSummary.direction === "CREDIT"));
  const canAssociate =
    Boolean(exception) &&
    !retired &&
    exception!.status === "OPEN" &&
    orderEligible &&
    ledgerEligible;

  const effectiveLedgerAmount =
    ledger?.amount_cents ?? ledgerSummary?.amount_cents ?? null;
  const effectiveLedgerTime =
    ledger?.occurred_at ?? ledgerSummary?.occurred_at ?? null;
  const effectiveLedgerOther =
    ledger?.other_account ?? ledgerSummary?.other_account ?? null;
  const effectiveLedgerNo =
    ledger?.provider_order_no ||
    ledger?.external_event_id ||
    ledgerSummary?.provider_order_no ||
    ledgerSummary?.external_event_id ||
    null;

  const associate = useAssociateIncome({
    actionLabel:
      order?.payment.status === "DISPUTED" ? "重新核对并确认收款" : "人工关联收款",
    orderId: exception?.order_id ?? "",
    ledgerId: isReversedConflict ? "" : (exception?.ledger_entry_id ?? ""),
    orderLabel: order?.product_name,
    orderSubtitle: order
      ? `应付 ${money(order.payable_amount_cents)} · #${order.merchant_order_no}`
      : undefined,
    orderAmountCents: order?.payable_amount_cents ?? null,
    ledgerLabel:
      !isReversedConflict && effectiveLedgerAmount !== null
        ? effectiveLedgerOther ||
          `${money(effectiveLedgerAmount)}${effectiveLedgerTime ? ` · ${dateTime(effectiveLedgerTime)}` : ""}`
        : undefined,
    ledgerSubtitle:
      !isReversedConflict && effectiveLedgerAmount !== null
        ? [
            `实收 ${money(effectiveLedgerAmount)}`,
            effectiveLedgerTime ? dateTime(effectiveLedgerTime) : null,
            effectiveLedgerNo,
          ]
            .filter(Boolean)
            .join(" · ")
        : undefined,
    ledgerAmountCents: isReversedConflict ? null : effectiveLedgerAmount,
    resetKey: `${exception?.status ?? ""}:${order?.version ?? ""}:${ledger?.active_match_count ?? ""}`,
  });

  const isOutgoingLedger =
    retired ||
    ledger?.direction === "DEBIT" ||
    ledgerSummary?.direction === "DEBIT";

  if (detailQuery.isPending) return <Skeleton className="h-48 w-full rounded-xl" />;
  if (detailQuery.error || !exception) {
    return <ErrorNotice error={detailQuery.error} retry={() => void detailQuery.refetch()} />;
  }

  return (
    <div className="flex min-w-0 flex-col gap-4">
      <div className="flex min-w-0 flex-col items-stretch gap-3 rounded-xl border bg-muted/25 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="text-sm font-medium text-foreground">异常诊断说明</div>
          <p className="text-xs leading-relaxed wrap-anywhere text-muted-foreground">
            {exceptionExplanation(exception)}
          </p>
        </div>
        {canAssociate &&
          ("to" in associate.action && associate.action.to ? (
            <Link
              global={associate.action.global}
              to={associate.action.to}
              className={cn(
                buttonVariants({ variant: "default" }),
                "h-auto max-w-full whitespace-normal py-1.5",
              )}
            >
              <Link2 data-icon="inline-start" />
              {associate.action.label}
            </Link>
          ) : (
            <Button
              type="button"
              disabled={associate.action.disabled}
              className="h-auto max-w-full whitespace-normal py-1.5"
              onClick={(e) => associate.action.onSelect?.(e.currentTarget)}
            >
              <Link2 data-icon="inline-start" />
              {associate.action.label}
            </Button>
          ))}
      </div>

      <div className="grid min-w-0 grid-cols-1 gap-4 lg:grid-cols-2">
        <Card size="sm">
          <CardHeader>
            <CardTitle>关联支付宝流水</CardTitle>
            <CardDescription>
              {isOutgoingLedger ? "查账抓取到的原始流水记录" : "查账抓取到的原始入账记录"}
            </CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            {!exception.ledger_entry_id ? (
              <p className="text-xs text-muted-foreground">无直接绑定的支付宝流水</p>
            ) : ledgerQuery.isPending ? (
              <Skeleton className="h-24 w-full" />
            ) : ledger ? (
              <>
                <MetaRow
                  label={isOutgoingLedger ? "交易金额" : "入账金额"}
                  value={ledger.amount_cents !== null ? money(ledger.amount_cents) : "金额有争议"}
                />
                <MetaRow
                  label="交易时间"
                  value={ledger.occurred_at ? dateTime(ledger.occurred_at) : "—"}
                />
                <MetaRow label="交易对方" value={ledger.other_account || "—"} />
                <MetaRow
                  label="支付宝备注"
                  value={ledger.memo || "—"}
                  multiline={Boolean(ledger.memo && ledger.memo.length > 14)}
                />
                <MetaRow
                  label="支付宝单号"
                  value={ledger.external_event_id}
                  mono
                  copyValue={ledger.external_event_id}
                />
              </>
            ) : (
              <MetaRow
                label="内部流水号"
                value={exception.ledger_entry_id}
                mono
                copyValue={exception.ledger_entry_id}
              />
            )}
          </CardContent>
        </Card>

        <Card size="sm">
          <CardHeader>
            <CardTitle>关联业务订单</CardTitle>
            <CardDescription>对应的商户待付或争议订单</CardDescription>
          </CardHeader>
          <CardContent className="divide-y">
            {!exception.order_id ? (
              <p className="text-xs text-muted-foreground">
                {canAssociate
                  ? "该笔流水尚未关联任何业务订单，可点击上方「人工关联收款」搜索并绑定待付或争议订单。"
                  : isOutgoingLedger
                    ? "支出或退款类流水不参与收款订单匹配。"
                    : "该笔流水暂无关联的业务订单。"}
              </p>
            ) : orderQuery.isPending ? (
              <Skeleton className="h-24 w-full" />
            ) : order ? (
              <>
                <MetaRow
                  label="商品名称"
                  value={
                    <Link
                      to={`/orders/${encodeURIComponent(order.order_id)}`}
                      className="font-medium underline underline-offset-4"
                    >
                      {order.product_name}
                    </Link>
                  }
                />
                <MetaRow label="应付金额" value={money(order.payable_amount_cents)} />
                <MetaRow
                  label="当前状态"
                  value={
                    <OrderStatusPill
                      paymentStatus={order.payment.status}
                      checkoutStatus={order.checkout.status}
                      refundMarked={order.refund_mark.marked}
                    />
                  }
                />
                <MetaRow
                  label="商户单号"
                  value={order.merchant_order_no}
                  mono
                  copyValue={order.merchant_order_no}
                />
              </>
            ) : (
              <MetaRow
                label="内部单号"
                value={exception.order_id}
                mono
                copyValue={exception.order_id}
              />
            )}
          </CardContent>
        </Card>
      </div>
      {associate.dialog}
    </div>
  );
}

function ConflictLivePane({ conflictId }: { conflictId: string }) {
  const api = useWorkspaceApi();
  const successToast = useSuccessToast();
  const [confirmOpen, setConfirmOpen] = useState(false);

  const detailQuery = useQuery({
    queryKey: ["conflict", conflictId],
    queryFn: ({ signal }) =>
      result(api.getLedgerConflict({ path: { conflictId }, signal })),
  });
  const detail = detailQuery.data?.data;

  if (detailQuery.isPending) return <Skeleton className="h-48 w-full rounded-xl" />;
  if (detailQuery.error || !detail) {
    return <ErrorNotice error={detailQuery.error} retry={() => void detailQuery.refetch()} />;
  }

  const conflict = detail.conflict;
  const canResolve =
    conflict.status === "OPEN" && conflict.conflict_type !== "RAW_PAGE_VARIANT";
  const action =
    conflict.conflict_type === "DUPLICATE_EXTERNAL_ID"
      ? "KEEP_EXISTING"
      : "ACKNOWLEDGE_ISOLATED";

  const isOpen = conflict.status === "OPEN";
  const isVariant = conflict.conflict_type === "RAW_PAGE_VARIANT";
  const bannerDescription = !isOpen
    ? "该账本冲突已处理完成，保留历史核查记录。"
    : isVariant
      ? "同一查账时间窗返回了与历史不同的账单页快照，系统已保留原始记录供审计核查。"
      : "系统自动保护了现有账本一致性，可核对下方差异后确认保留原流水或维持隔离。";

  return (
    <div className="flex flex-col gap-4">
      <div
        className={cn(
          "flex flex-wrap items-center justify-between gap-3 rounded-xl border p-4",
          isOpen && !isVariant
            ? "border-destructive/25 bg-destructive/6"
            : "bg-muted/25",
        )}
      >
        <div className="flex min-w-0 flex-1 items-start gap-2.5">
          <ShieldAlert
            className={cn(
              "mt-0.5 size-4 shrink-0",
              isOpen && !isVariant ? "text-destructive" : "text-muted-foreground",
            )}
          />
          <div className="flex flex-col gap-1">
            <div className="text-sm font-medium text-foreground">
              {label(conflict.conflict_type)}
            </div>
            <p className="text-xs text-muted-foreground">{bannerDescription}</p>
          </div>
        </div>
        {canResolve && (
          <Button
            type="button"
            className="h-auto max-w-full whitespace-normal py-1.5"
            onClick={() => setConfirmOpen(true)}
          >
            {label(action)}
          </Button>
        )}
      </div>

      {(detail.incoming_event || detail.existing_ledger_entry) && (
        <Card size="sm">
          <CardHeader>
            <CardTitle>账单差异对照</CardTitle>
          </CardHeader>
          <CardContent>
            <ConflictComparison detail={detail} />
          </CardContent>
        </Card>
      )}

      {detail.raw_page && (
        <Card size="sm">
          <CardHeader>
            <CardTitle>查账批次信息</CardTitle>
          </CardHeader>
          <CardContent className="divide-y">
            <MetaRow label="抓取时间" value={dateTime(detail.raw_page.received_at)} />
            <MetaRow
              label="支付宝签名验签"
              value={detail.raw_page.signature_verified ? "验签通过" : "验签未通过"}
            />
            <MetaRow
              label="查账时间窗"
              value={`${dateTime(detail.raw_page.window_start)} ~ ${dateTime(detail.raw_page.window_end)}`}
            />
          </CardContent>
        </Card>
      )}

      {confirmOpen && (
        <ReasonDialog
          title={label(action)}
          description={
            action === "KEEP_EXISTING"
              ? "保留已有支付宝流水记录，忽略本次重复但字段不一致的返回。"
              : "确认将该异常格式流水维持隔离状态并关闭此冲突提醒。"
          }
          action="确认处理冲突"
          onClose={() => setConfirmOpen(false)}
          execute={(reason, operationId, signal) =>
            result(
              api.resolveLedgerConflict({
                path: { conflictId: conflict.conflict_id },
                signal,
                body: { conflict_operation_id: operationId, action, reason },
              }),
            )
          }
          onSuccess={() => {
            setConfirmOpen(false);
            successToast("账本冲突已处理");
            void refreshFinancialRecords();
          }}
        />
      )}
    </div>
  );
}

function NotificationLivePane({
  deliveryId,
  item,
}: {
  deliveryId: string;
  item: AdminWorkItem;
}) {
  const { clientId: workspaceClientId } = useWorkspace();
  const api = useWorkspaceApi();
  const quickRetry = useQuickRetryDelivery();

  const detailQuery = useQuery({
    queryKey: ["notification", deliveryId],
    queryFn: ({ signal }) =>
      result(api.getWebhookDelivery({ path: { deliveryId }, signal })),
  });
  const detail = detailQuery.data?.data;
  const redelivery = useRedelivery(detail ? { ...detail, attempts: [] } : null);

  if (detailQuery.isPending) return <Skeleton className="h-48 w-full rounded-xl" />;
  if (detailQuery.error || !detail) {
    return <ErrorNotice error={detailQuery.error} retry={() => void detailQuery.refetch()} />;
  }

  const delivery = detail.delivery;
  const state = deliveryState(detail);
  const retryBusy = quickRetry.isPending(delivery.delivery_id);
  const canQuickRetry = state.retryable;
  const canRedeliver = state.resendable && delivery.status === "DEAD_LETTER";
  const headline =
    !state.confirmationRevoked &&
    delivery.status !== "ACKNOWLEDGED" &&
    delivery.last_error_code
      ? notificationErrorName(delivery.last_error_code)
      : deliveryPhrase(detail);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col items-stretch gap-3 rounded-xl border bg-muted/25 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex min-w-0 flex-1 flex-col gap-1">
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-medium text-foreground">{headline}</span>
            <DeliveryStatusPill
              status={delivery.status}
              confirmationRevoked={state.confirmationRevoked}
            />
          </div>
          <p className="text-xs text-muted-foreground tabular-nums">
            已尝试投递 {delivery.attempt_count} 次 · 创建于 {dateTime(delivery.created_at)}
          </p>
        </div>

        {canQuickRetry ? (
          <Button
            type="button"
            disabled={retryBusy}
            onClick={() => quickRetry.run(delivery.delivery_id, detail.event.order_id)}
          >
            {retryBusy ? (
              <Spinner data-icon="inline-start" />
            ) : (
              <Send data-icon="inline-start" />
            )}
            立即重试
          </Button>
        ) : canRedeliver ? (
          <Button
            type="button"
            disabled={redelivery.sent}
            onClick={(e) => redelivery.open(e.currentTarget)}
          >
            <Send data-icon="inline-start" />
            {redelivery.sent ? "已发起重发" : "重新发送通知"}
          </Button>
        ) : null}
      </div>

      <Card size="sm">
        <CardHeader>
          <CardTitle>投递目标与关联订单</CardTitle>
        </CardHeader>
        <CardContent className="divide-y">
          {!workspaceClientId && detail.target.api_client_id && (
            <MetaRow
              label="目标商户网站"
              value={
                <SiteHoverLink
                  clientId={detail.target.api_client_id}
                  name={detail.target.site_name}
                />
              }
            />
          )}
          <MetaRow
            label="回调地址"
            value={detail.target.target_url}
            mono
            copyValue={detail.target.target_url}
          />
          <MetaRow label="事件类型" value={label(detail.event.event_type)} />
          <MetaRow
            label="关联订单"
            value={
              <Link
                to={`/orders/${encodeURIComponent(detail.event.order_id)}`}
                className="font-mono text-xs underline underline-offset-4"
              >
                {item.order_summary?.product_name ?? detail.event.order_id}
              </Link>
            }
          />
          {state.nextAttemptAt && (
            <MetaRow
              label={nextAttemptLabel(detail)}
              value={dateTime(state.nextAttemptAt)}
            />
          )}
        </CardContent>
      </Card>
      {redelivery.dialog}
    </div>
  );
}
