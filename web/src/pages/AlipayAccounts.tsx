import { useEffect, useId, useRef, useState, type ReactNode } from "react";
import { onlineManager, useMutation, useQuery } from "@tanstack/react-query";
import { useLocation, useParams } from "react-router";
import {
  ArrowRight,
  CheckCircle2,
  ChevronDown,
  Circle,
  Info,
  KeyRound,
  MoreHorizontal,
  Plus,
  QrCode,
  RefreshCw,
  ShieldCheck,
  Wallet,
} from "lucide-react";
import { api, ApiError, queryClient, refreshOperationalData, result, type AlipayAccountInput } from "@/api/client";
import { isReadOnlyDemo } from "@/demo-mode";
import { useDirtyDraft, useOperationNavigation } from "@/drafts";
import { manualScanActive, manualScanUnavailable } from "@/lib/manual-ledger-scan";
import { useFixedOperation } from "@/lib/fixed-operation";
import { useOperationKey } from "@/lib/idempotency";
import { isOperationResultUnknown, useOperationWait } from "@/hooks/use-operation-wait";
import { useListReturnRestoration } from "@/lib/list-return";
import { Link, useDetailBack, useNavigate } from "@/navigation";
import {
  accountHealth,
  accountHealthTone,
  accountSaved,
  accountState,
  accountStateTone,
  alipayAccountKey,
  alipayAccountsKey,
  alipayAccountsQuery,
  type AlipayAccount,
} from "@/lib/alipay-accounts";
import { alipayApplicationUrl } from "@/lib/application-key";
import { cn } from "@/lib/utils";
import { dateTime } from "@/lib/format";
import { MobileHeaderActions } from "@/components/admin/mobile-chrome-context";
import { CopyableText, PageHeader, PageRefreshButton, PageShell } from "@/components/admin/page-shell";
import { StickyDirtyBar, useFormSaveShortcut } from "@/components/admin/sticky-dirty-bar";
import { StatusPill } from "@/components/admin/status-pill";
import { SiteHoverLink } from "@/components/admin/entity-hover-cards";
import { OverlayActions } from "@/components/overlay-actions";
import { useOverlayCloseGuard, useOverlayContext } from "@/lib/overlay-context";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { CollectionCodeField } from "@/components/CollectionCodeField";
import { CopyValue } from "@/components/copy-value";
import { SitePicker } from "@/components/site-picker";
import { ErrorNotice, QueryView } from "@/components/request-state";
import { useErrorToast, useSuccessToast } from "@/components/Feedback";
import { OperationRecoveryNotice } from "@/components/operation-recovery-notice";
import { OperationNavigationDialog } from "@/components/operation-navigation-dialog";
import { Button, buttonVariants } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Badge } from "@/components/ui/badge";
import { Input } from "@/components/ui/input";
import { InputGroup, InputGroupAddon, InputGroupTextarea } from "@/components/ui/input-group";
import { Item, ItemActions, ItemContent, ItemDescription, ItemTitle } from "@/components/ui/item";
import { Separator } from "@/components/ui/separator";
import { Textarea } from "@/components/ui/textarea";
import { Switch } from "@/components/ui/switch";
import { Spinner } from "@/components/ui/spinner";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import {
  Card,
  CardAction,
  CardContent,
  CardDescription,
  CardFooter,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import {
  Field,
  FieldDescription,
  FieldContent,
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldTitle,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from "@/components/ui/collapsible";
import {
  Empty,
  EmptyContent,
  EmptyDescription,
  EmptyHeader,
  EmptyMedia,
  EmptyTitle,
} from "@/components/ui/empty";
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

export default function AlipayAccountsPage() {
  const { accountId } = useParams();
  const accounts = useQuery({
    ...alipayAccountsQuery,
    enabled: !accountId,
  });
  const detailHeaderQuery = useQuery({
    queryKey: alipayAccountKey(accountId ?? ""),
    queryFn: async ({ signal }): Promise<{ data: AlipayAccount }> =>
      result(api.getAlipayAccount({ path: { accountId: accountId! }, signal })),
    enabled: Boolean(accountId && accountId !== "new"),
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });

  const detailBack = useDetailBack("/settings/accounts", "返回收款渠道", { global: true });

  if (accountId) {
    const activeAccount =
      accountId !== "new" ? detailHeaderQuery.data?.data : undefined;
    return (
      <PageShell width="sm" data-alipay-accounts>
        <PageHeader
          back={detailBack}
          eyebrow={
            activeAccount ? (
              <span className="inline-flex min-w-0 max-w-full items-center gap-1 font-mono text-xs text-muted-foreground">
                <span className="shrink-0">账号 ID</span>
                <CopyableText value={activeAccount.id} label="复制账号 ID">
                  {activeAccount.id}
                </CopyableText>
              </span>
            ) : undefined
          }
          title={
            accountId === "new"
              ? "添加支付宝收款账号"
              : (activeAccount?.name ?? "支付宝渠道配置")
          }
          badge={
            activeAccount ? (
              <StatusPill tone={accountStateTone(activeAccount)}>
                {accountState(activeAccount)}
              </StatusPill>
            ) : undefined
          }
          description="配置个人或商家收款码与开放平台应用密钥，所有接入网站均可按策略调用。"
        />
        <AlipayAccountDetail accountId={accountId} />
      </PageShell>
    );
  }

  return (
    <PageShell width="xl" data-alipay-accounts>
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="刷新渠道状态"
          title="刷新状态"
          disabled={accounts.isFetching}
          onClick={() => void accounts.refetch()}
        >
          <RefreshCw aria-hidden="true" className={cn(accounts.isFetching && "animate-spin")} />
        </Button>
        <Link
          global
          to="/settings/accounts/new"
          aria-label="添加支付宝账号"
          title="添加支付宝账号"
          className={buttonVariants({ variant: "ghost", size: "icon" })}
        >
          <Plus aria-hidden="true" />
        </Link>
      </MobileHeaderActions>
      <PageHeader
        title="收款渠道（支付宝账号）"
        description="统一管理支付宝收款码、开放平台 RSA2 查账密钥、实时轮询心跳与关联网站。"
        hideActionsOnMobile
        actions={
          <>
            <PageRefreshButton
              busy={accounts.isFetching}
              onClick={() => void accounts.refetch()}
              label="刷新状态"
            />
            <Link
              global
              to="/settings/accounts/new"
              className={buttonVariants({ size: "sm" })}
            >
              <Plus data-icon="inline-start" />
              添加支付宝账号
            </Link>
          </>
        }
      />
      <AlipayAccountList />
    </PageShell>
  );
}

function ChannelCardScanButton({ account }: { account: AlipayAccount }) {
  const successToast = useSuccessToast();
  const errorToast = useErrorToast();
  const scan = useMutation({
    networkMode: "always",
    mutationFn: () =>
      result(api.requestLedgerScan({ body: { alipay_account_id: account.id } })),
    onSuccess: () => {
      successToast(`已触发「${account.name}」立即查账`);
      void refreshOperationalData();
      void queryClient.invalidateQueries({ queryKey: alipayAccountsKey });
    },
    onError: (err) => {
      errorToast(err instanceof Error ? err.message : "立即查账请求失败，请稍后重试。");
    },
  });

  if (!account.configured || account.environment !== "PRODUCTION") return null;

  const demo = isReadOnlyDemo();
  const capability = account.manual_scan;
  const active = manualScanActive(capability?.request);
  const schedulerUnattached = Boolean(account.health && !capability);
  const unavailable = schedulerUnattached || (capability ? !capability.available : false);
  const reason = demo
    ? "只读演示模式下不可触发实时查账。"
    : active
      ? "该账号正在执行查账，请稍候。"
      : schedulerUnattached || (capability?.unavailable_reason === "not_configured" && account.configured)
        ? "当前环境未启用实时查账调度。"
        : unavailable
          ? manualScanUnavailable[capability?.unavailable_reason ?? "stopped"]
          : undefined;
  const disabled = demo || scan.isPending || active || unavailable;

  return (
    <Button
      type="button"
      variant="outline"
      size="xs"
      className="max-md:min-h-9 max-md:px-3 max-md:text-xs"
      disabled={disabled}
      title={reason ?? undefined}
      onClick={() => scan.mutate()}
    >
      {scan.isPending || active ? (
        <Spinner data-icon="inline-start" />
      ) : (
        <RefreshCw data-icon="inline-start" />
      )}
      {active ? "查账处理中…" : "立即查账"}
    </Button>
  );
}

export function AlipayAccountList({
  onSelect,
}: {
  onSelect?: (id: string) => void;
}) {
  const accounts = useQuery(alipayAccountsQuery);
  const { recordAttrs, rememberBeforeLeave } = useListReturnRestoration({
    ready: Boolean(accounts.data) && !onSelect,
  });

  return (
    <QueryView query={accounts}>
      {({ data }) =>
        data.length === 0 ? (
          <Card className="py-10" data-account-list>
            <Empty>
              <EmptyHeader>
                <EmptyMedia variant="icon">
                  <Wallet />
                </EmptyMedia>
                <EmptyTitle>还没有添加支付宝收款账号</EmptyTitle>
                <EmptyDescription>
                  添加一个支付宝账号并完成开放平台密钥与收款码配置后，即可为全部业务网站自动收款与查账。
                </EmptyDescription>
              </EmptyHeader>
              <EmptyContent>
                {onSelect ? (
                  <Button onClick={() => onSelect("new")}>
                    <Plus data-icon="inline-start" />
                    添加第一个支付宝账号
                  </Button>
                ) : (
                  <Link
                    global
                    to="/settings/accounts/new"
                    className={buttonVariants()}
                  >
                    <Plus data-icon="inline-start" />
                    添加第一个支付宝账号
                  </Link>
                )}
              </EmptyContent>
            </Empty>
          </Card>
        ) : (
          <div
            className="grid grid-cols-1 gap-4 lg:grid-cols-2"
            data-account-list
          >
            {data.map((account) => {
              const isHistorical = account.environment !== "PRODUCTION";
              const healthText = accountHealth(account);

              return (
                <Card
                  key={account.id}
                  size="sm"
                  {...(!onSelect ? recordAttrs(account.id) : undefined)}
                  className="justify-between transition-shadow hover:shadow-sm"
                >
                  <CardHeader>
                    <div className="flex items-start justify-between gap-3">
                      <div className="flex min-w-0 items-center gap-2.5">
                        <div className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-primary/8 text-primary">
                          <Wallet className="size-4" />
                        </div>
                        <div className="min-w-0">
                          <CardTitle className="truncate">
                            {onSelect ? (
                              <Button
                                type="button"
                                variant="link"
                                className="h-auto p-0 text-base font-semibold text-foreground"
                                onClick={() => onSelect(account.id)}
                              >
                                {account.name}
                              </Button>
                            ) : (
                              <Link
                                global
                                to={`/settings/accounts/${encodeURIComponent(account.id)}`}
                                onClick={() => rememberBeforeLeave(account.id, undefined, account.name)}
                                className="hover:underline"
                              >
                                {account.name}
                              </Link>
                            )}
                          </CardTitle>
                          <CardDescription className="truncate font-mono text-xs">
                            {account.app_id
                              ? `AppID: ${account.app_id}`
                              : "开放平台 App ID 待配置"}
                          </CardDescription>
                        </div>
                      </div>

                      <StatusPill tone={accountStateTone(account)}>
                        {accountState(account)}
                      </StatusPill>
                    </div>
                  </CardHeader>

                  <CardContent className="flex flex-col gap-3">
                    {isHistorical ? (
                      <p className="rounded-lg bg-muted/35 px-3 py-2 text-xs text-muted-foreground">
                        旧版测试环境账号已停用，仅保留历史订单与账单记录。
                      </p>
                    ) : (
                      <div
                        className={cn(
                          "grid gap-2 rounded-lg bg-muted/35 p-2.5 text-xs",
                          account.configured ? "grid-cols-3" : "grid-cols-2",
                        )}
                      >
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                            <QrCode className="size-3 shrink-0" /> 收款码
                          </span>
                          <span className="truncate font-medium text-foreground">
                            {account.code_payload ? "已解析就绪" : "待上传"}
                          </span>
                        </div>
                        <div className="flex min-w-0 flex-col gap-0.5">
                          <span className="flex items-center gap-1 truncate text-[11px] text-muted-foreground">
                            <ShieldCheck className="size-3 shrink-0" /> 密钥
                          </span>
                          <span className="truncate font-medium text-foreground">
                            {account.pending_application_key
                              ? "待激活"
                              : account.application_public_key &&
                                  account.platform_public_key
                                ? "双向已配对"
                                : "待配对"}
                          </span>
                        </div>
                        {account.configured && (
                          <div className="flex min-w-0 flex-col gap-0.5">
                            <span className="truncate text-[11px] text-muted-foreground">查账心跳</span>
                            <span className="truncate font-medium text-foreground">
                              {healthText}
                            </span>
                          </div>
                        )}
                      </div>
                    )}

                    {/* Assigned Merchant Sites (omit placeholder when unconfigured & unassigned) */}
                    {(account.configured || account.sites.length > 0) && (
                      <div className="flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="text-muted-foreground">服务网站：</span>
                        {account.sites.length > 0 ? (
                          account.sites.map((s) => (
                            <Badge
                              key={s.client_id}
                              variant="secondary"
                              className="font-normal"
                            >
                              <SiteHoverLink
                                clientId={s.client_id}
                                name={s.name}
                                className="hover:underline"
                              />
                            </Badge>
                          ))
                        ) : (
                          <span className="text-muted-foreground">暂未分配</span>
                        )}
                      </div>
                    )}
                  </CardContent>

                  <CardFooter className="justify-between border-t bg-muted/15 py-2.5">
                    <div className="flex items-center gap-2">
                      {!onSelect && <ChannelCardScanButton account={account} />}
                      {account.configured && !isHistorical && account.health?.last_success_at && (
                        <span className="hidden text-[11px] text-muted-foreground tabular-nums sm:inline">
                          最近成功 {dateTime(account.health.last_success_at)}
                        </span>
                      )}
                    </div>

                    {onSelect ? (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() => onSelect(account.id)}
                      >
                        {isHistorical ? "查看记录" : account.configured ? "配置渠道" : "继续配置"}
                        <ArrowRight data-icon="inline-end" />
                      </Button>
                    ) : (
                      <Link
                        global
                        to={`/settings/accounts/${encodeURIComponent(account.id)}`}
                        onClick={() => rememberBeforeLeave(account.id, undefined, account.name)}
                        className={buttonVariants({
                          variant: "outline",
                          size: "xs",
                          className: "max-md:min-h-9 max-md:px-3 max-md:text-xs",
                        })}
                      >
                        {isHistorical ? "查看记录" : account.configured ? "配置渠道" : "继续配置"}
                        <ArrowRight data-icon="inline-end" />
                      </Link>
                    )}
                  </CardFooter>
                </Card>
              );
            })}
          </div>
        )
      }
    </QueryView>
  );
}

export function AlipayAccountDetail({
  accountId,
  onSaved,
  onBack,
  onRefreshLockChange,
}: {
  accountId: string;
  onSaved?: (account: AlipayAccount) => void;
  onBack?: () => void;
  onRefreshLockChange?: (locked: boolean) => void;
}) {
  const account = useQuery({
    queryKey: alipayAccountKey(accountId),
    queryFn: async ({ signal }): Promise<{ data: AlipayAccount }> =>
      result(api.getAlipayAccount({ path: { accountId }, signal })),
    enabled: accountId !== "new",
    staleTime: Infinity,
    refetchOnWindowFocus: false,
  });
  return accountId === "new" ? (
    <AlipayAccountEditor
      key="new"
      initial={null}
      onSaved={onSaved}
      onBack={onBack}
      onRefreshLockChange={onRefreshLockChange}
    />
  ) : (
    <QueryView query={account}>
      {({ data }) => (
        <AlipayAccountEditor
          key={data.id}
          initial={data}
          onSaved={onSaved}
          onBack={onBack}
          onRefreshLockChange={onRefreshLockChange}
        />
      )}
    </QueryView>
  );
}

function accountConfiguration(account: AlipayAccount | null) {
  return {
    name: account?.name ?? "",
    enabled: account?.enabled ?? true,
    code_payload: account?.code_payload ?? "",
    app_id: account?.app_id ?? "",
    platform_public_key: account?.platform_public_key ?? "",
  };
}
type AccountDraft = ReturnType<typeof accountConfiguration>;
type AccountField = keyof AccountDraft | "private_key";
const accountFieldLabels: Record<AccountField, string> = {
  name: "账号名称", enabled: "接收新订单", code_payload: "收款码",
  app_id: "App ID", platform_public_key: "支付宝公钥", private_key: "导入的应用私钥",
};
type AccountConflict = { field: AccountField; local: string | boolean; remote: string | boolean };
type AccountCreation = { body: AlipayAccountInput & { operation_id: string }; checkAfter: boolean };

function readCreatedAccount(value: unknown, operationId: string): AlipayAccount {
  const object = (item: unknown): item is Record<string, unknown> => item !== null && typeof item === "object" && !Array.isArray(item);
  const nullableText = (item: unknown) => item === null || typeof item === "string";
  const timestamp = (item: unknown) => typeof item === "string" && Number.isFinite(Date.parse(item));
  const account = object(value) ? value.data : undefined;
  if (!object(account) || account.id !== "alipay_" + operationId || !Number.isSafeInteger(account.revision) || Number(account.revision) < 0 ||
      typeof account.name !== "string" || !account.name || typeof account.enabled !== "boolean" ||
      !["PRODUCTION", "SANDBOX"].includes(String(account.environment)) ||
      !["code_payload", "app_id", "platform_public_key", "provider_account_key", "application_public_key", "application_key_fingerprint"].every(key => nullableText(account[key])) ||
      typeof account.configured !== "boolean" || typeof account.deletable !== "boolean" ||
      !Array.isArray(account.sites) || !account.sites.every(site => object(site) && typeof site.client_id === "string" && typeof site.name === "string") ||
      !timestamp(account.created_at) || !timestamp(account.updated_at) ||
      (account.last_check !== null && (!object(account.last_check) || typeof account.last_check.ok !== "boolean" ||
        !timestamp(account.last_check.checked_at) || typeof account.last_check.message !== "string")) ||
      (account.pending_application_key !== null && (!object(account.pending_application_key) ||
        !["change_id", "public_key", "fingerprint", "app_id"].every(key => typeof (account.pending_application_key as Record<string, unknown>)[key] === "string") ||
        !["PRODUCTION", "SANDBOX"].includes(String(account.pending_application_key.environment)) || !timestamp(account.pending_application_key.created_at))) ||
      (account.health !== undefined && (!object(account.health) || typeof account.health.state !== "string" ||
        !nullableText(account.health.last_success_at) || !nullableText(account.health.last_error_code) || typeof account.health.collection_ready !== "boolean"))) {
    throw new Error("服务未返回完整的账号结果，请重试上一次操作。");
  }
  return account as AlipayAccount;
}

const accountSections = [["basic", "基本信息"], ["application", "应用信息"], ["collection", "收款码"], ["usage", "使用情况"]] as const;
function AccountPanel({ tabbed, value, children }: { tabbed: boolean; value: string; children: ReactNode }) {
  return tabbed ? <TabsContent value={value} keepMounted data-account-panel={value}><FieldGroup>{children}</FieldGroup></TabsContent> : <>{children}</>;
}
function AccountFormFooter({
  tabbed,
  hideOnMobile = false,
  children,
}: {
  tabbed: boolean;
  hideOnMobile?: boolean;
  children: ReactNode;
}) {
  return tabbed ? (
    <>{children}</>
  ) : (
    <CardFooter
      className={cn(
        "flex flex-wrap justify-end gap-2",
        hideOnMobile && "max-md:hidden",
      )}
    >
      {children}
    </CardFooter>
  );
}
function AccountPublicKeyField({ value, title = "应用公钥", copyLabel = "复制应用公钥" }: { value: string; title?: string; copyLabel?: string }) {
  const id = useId();
  return <Field data-account-public-key>
    <FieldLabel htmlFor={id}>{title}</FieldLabel>
    <InputGroup className="min-w-0 max-w-full overflow-hidden">
      <InputGroupTextarea id={id} value={value} readOnly rows={3} className="settings-long-text min-w-0 max-w-full resize-y" spellCheck={false} />
      <InputGroupAddon align="block-end" className="justify-end">
        <CopyValue value={value} label={copyLabel} buttonOnly inputGroup tooltip />
      </InputGroupAddon>
    </InputGroup>
    <FieldDescription>上传到对应的支付宝应用，再将支付宝提供的公钥填入下方。</FieldDescription>
  </Field>;
}

function AccountSiteSettings() {
  const navigate = useNavigate();
  return <Collapsible className="flex min-w-0 flex-col pt-1">
    <div className="flex flex-wrap gap-2">
      <CollapsibleTrigger render={<Button type="button" variant="secondary" size="sm" />}>
        分配给已有网站
      </CollapsibleTrigger>
      <Link to="/sites/new" className={buttonVariants({ variant: "secondary", size: "sm" })}>+ 添加网站</Link>
    </div>
    <CollapsibleContent>
      <div className="pt-3">
        <SitePicker value="" onChange={clientId => navigate("/sites/" + clientId + "/settings/collection")} />
      </div>
    </CollapsibleContent>
  </Collapsible>;
}

export function AlipayAccountEditor({
  initial,
  onSaved,
  onBack,
  onRefreshLockChange,
}: {
  initial: AlipayAccount | null;
  onSaved?: (account: AlipayAccount) => void;
  onBack?: () => void;
  onRefreshLockChange?: (locked: boolean) => void;
}) {
  const overlay = useOverlayContext();
  const tabbed = !!overlay || !!onBack;
  const formId = useId();
  const successToast = useSuccessToast();
  const runOperation = useOperationWait();
  const navigate = useNavigate();
  const location = useLocation();
  const navigationFeedback = location.state as {
    savedAccountId?: string;
    savedAccountRevision?: number;
    checkFailure?: string;
    accountPanel?: string;
  } | null;
  const hasSavedFeedback = initial !== null &&
    navigationFeedback?.savedAccountId === initial.id &&
    navigationFeedback?.savedAccountRevision === initial.revision;
  const [panel, setPanel] = useState(() => hasSavedFeedback && accountSections.some(([value]) => value === navigationFeedback?.accountPanel)
    ? navigationFeedback!.accountPanel! : initial?.pending_application_key ? "application" : "basic");
  const [saved, setSaved] = useState(initial);
  const creationKey = useOperationKey();
  const creationConfirmed = useRef(false);
  const [leavingCreation, setLeavingCreation] = useState(false);
  const historical = saved?.environment === "SANDBOX";
  const [draft, setDraft] = useState(() => accountConfiguration(initial));
  const [privateKey, setPrivateKey] = useState("");
  const [privateKeyOpen, setPrivateKeyOpen] = useState(false);
  const [decoding, setDecoding] = useState(false);
  const [savedMessage, setSavedMessage] = useState(() =>
    hasSavedFeedback ? "账号已保存" : "",
  );
  const [initialCheckFailure, setInitialCheckFailure] = useState(() =>
    hasSavedFeedback
      ? navigationFeedback?.checkFailure
      : undefined,
  );
  const [confirmation, setConfirmation] = useState<
    "delete" | "regenerate" | "discard" | null
  >(null);
  const [activationKey, setActivationKey] = useState("");
  const [keyChangeId, setKeyChangeId] = useState(() => crypto.randomUUID());
  const [needsReload, setNeedsReload] = useState<"conflict" | "unknown" | null>(null);
  const [review, setReview] = useState<{ account: AlipayAccount; draft: AccountDraft; conflicts: AccountConflict[] } | null>(null);
  const [choices, setChoices] = useState<Partial<Record<AccountField, "local" | "remote">>>({});
  const form = useRef<HTMLFormElement>(null);
  const invalidDraftField = useRef<HTMLElement | null>(null);
  const focusedSaveError = useRef<Error | null>(null);
  const mounted = useRef(true);
  const completedNavigation = useRef(false);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);
  const dirty =
    JSON.stringify(draft) !== JSON.stringify(accountConfiguration(saved)) ||
    privateKey !== "";
  const creating = saved === null;
  const readyToCheck = Boolean(
    draft.app_id.trim() &&
      draft.platform_public_key.trim() &&
      (privateKey.trim() || saved?.application_public_key),
  );
  const savedReadyToCheck = Boolean(
    saved?.app_id &&
      saved.platform_public_key &&
      saved.application_public_key,
  );
  const showFormActions = (!tabbed || panel !== "usage" || dirty) && !(tabbed && !historical && panel === "application" && saved?.pending_application_key && !dirty);
  const clear = useDirtyDraft(dirty);
  const clearActivationDraft = useDirtyDraft(activationKey !== "");

  function handleWriteError(error: Error) {
    const unknown = isOperationResultUnknown(error);
    if (unknown ||
        (error instanceof ApiError && error.code === "alipay_account_revision_conflict")) {
      setNeedsReload(unknown ? "unknown" : "conflict");
      setConfirmation(null);
      setSavedMessage("");
    }
  }

  function applyReload(account: AlipayAccount, configuration: AccountDraft, keepPrivateKey: boolean) {
    if (account.pending_application_key?.change_id !== saved?.pending_application_key?.change_id) {
      setActivationKey("");
      clearActivationDraft();
    }
    setSaved(account);
    setDraft(configuration);
    if (!keepPrivateKey) setPrivateKey("");
    setKeyChangeId(crypto.randomUUID());
    setNeedsReload(null);
    setReview(null);
    setChoices({});
    setConfirmation(null);
    setSavedMessage("账号配置已重新读取");
    setInitialCheckFailure(undefined);
    save.reset();
    key.reset();
    remove.reset();
    check.reset();
    queryClient.setQueryData(alipayAccountKey(account.id), { data: account });
  }
  const reload = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async () => {
      if (!onlineManager.isOnline() || !navigator.onLine)
        throw new Error("网络已断开，恢复连接后请重新读取。");
      try {
        const response = await runOperation(signal => result(api.getAlipayAccount({ path: { accountId: saved!.id }, signal })));
        return response.data;
      } catch (error) {
        if (error instanceof ApiError && error.code === "alipay_account_not_found") return null;
        throw error;
      }
    },
    onSuccess: (account) => {
      if (!mounted.current) return;
      if (account === null) {
        leaveDeletedAccount();
        return;
      }
      const base = accountConfiguration(saved);
      const remote = accountConfiguration(account);
      const configuration = { ...remote };
      const conflicts: AccountConflict[] = [];
      const applicationChanged = saved?.app_id !== account.app_id || saved?.platform_public_key !== account.platform_public_key ||
        saved?.application_key_fingerprint !== account.application_key_fingerprint ||
        saved?.pending_application_key?.change_id !== account.pending_application_key?.change_id;
      for (const field of Object.keys(configuration) as (keyof AccountDraft)[]) {
        const local = draft[field];
        if (local === base[field]) continue;
        if (remote[field] !== local && (remote[field] !== base[field] ||
          (applicationChanged && (field === "app_id" || field === "platform_public_key")))) {
          conflicts.push({ field, local, remote: remote[field] });
        } else Object.assign(configuration, { [field]: local });
      }
      if (privateKey.trim() && applicationChanged)
        conflicts.push({ field: "private_key", local: "使用已填写的私钥", remote: "保留服务器私钥" });
      if (conflicts.length) {
        setReview({ account, draft: configuration, conflicts });
        setChoices({});
      } else applyReload(account, configuration, !!privateKey);
    },
  });

  async function accepted(account: AlipayAccount, message: string) {
    if (mounted.current) {
      check.reset();
      setInitialCheckFailure(undefined);
      setSaved(account);
      setDraft(accountConfiguration(account));
      setPrivateKey("");
      setSavedMessage(message);
      clear();
      onSaved?.(account);
    }
    await accountSaved(account);
  }
  const check = useMutation({
    networkMode: "always",
    retry: false,
    onMutate: () => { completedNavigation.current = false; setInitialCheckFailure(undefined); },
    mutationFn: (id: string) => {
      if (historical) throw new Error("此账号仅保留历史记录，请添加已上线应用的支付宝账号。");
      return runOperation(signal => result(api.checkAlipayAccount({ path: { accountId: id }, body: {}, signal })));
    },
    onSuccess: ({ data }) => {
      setSaved(account => account ? { ...account, last_check: data } : account);
      if (data.ok) successToast("查账连接测试通过");
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: alipayAccountsKey });
      void queryClient.invalidateQueries({ queryKey: ["status"] });
    },
  });
  const save = useMutation({
    networkMode: "always",
    retry: false,
    onError: handleWriteError,
    onMutate: () => { completedNavigation.current = false; },
    mutationFn: async (checkAfter: boolean) => {
      if (historical) throw new Error("此账号仅保留历史记录，请添加已上线应用的支付宝账号。");
      const input = {
        ...draft,
        environment: "PRODUCTION" as const,
        name: draft.name.trim(),
        code_payload: draft.code_payload.trim() || null,
        app_id: draft.app_id.trim() || null,
        platform_public_key: draft.platform_public_key.trim() || null,
        ...(privateKey.trim() ? { private_key: privateKey.trim() } : {}),
      };
      if (!saved) throw new Error("请先创建账号。");
      const response = await runOperation(signal => result(
        api.updateAlipayAccount({
          path: { accountId: saved.id },
          body: { ...input, revision: saved.revision },
          signal,
        }),
      ));
      return { account: response.data, checkAfter, created: false };
    },
    onSuccess: finishSave,
  });
  async function finishSave({ account, checkAfter, created }: { account: AlipayAccount; checkAfter: boolean; created: boolean }) {
    await accepted(account, "账号已保存");
    if (created && onBack) setPanel("application");
    let checkFailure: string | undefined;
    if (checkAfter && mounted.current) {
      try {
        const checked = await check.mutateAsync(account.id);
        queryClient.setQueryData(alipayAccountKey(account.id), {
          data: { ...account, last_check: checked.data },
        });
      } catch (error) {
        checkFailure =
          error instanceof Error ? error.message : "连接测试暂不可用";
      }
    }
    if (created && mounted.current && !onBack) {
      completedNavigation.current = true;
      void navigate("/settings/accounts/" + account.id, {
        replace: true,
        state: { savedAccountId: account.id, savedAccountRevision: account.revision, checkFailure,
          ...(tabbed ? { accountPanel: panel === "basic" ? "application" : panel } : {}) },
      });
    }
  }
  const creation = useFixedOperation({
    execute: async (input: AccountCreation, signal) => {
      const response = await result(api.createAlipayAccount({ body: input.body, signal }));
      return { account: readCreatedAccount(response, input.body.operation_id), checkAfter: input.checkAfter, created: true };
    },
    onSuccess: value => {
      creationConfirmed.current = true;
      void finishSave(value);
    },
    isSafeRejection: error => error instanceof ApiError && error.status === 422 && error.code === "settings_validation_failed",
  });
  const key = useMutation({
    networkMode: "always",
    retry: false,
    onError: handleWriteError,
    onMutate: () => { completedNavigation.current = false; },
    mutationFn: async (
      action: "generate" | "regenerate" | "activate" | "discard",
    ) => {
      if (!saved) throw new Error("请先保存账号，再生成应用密钥。");
      if (historical && action !== "discard") throw new Error("此账号仅保留历史记录，请添加已上线应用的支付宝账号。");
      let account = saved;
      if ((action === "generate" || action === "regenerate") && dirty) {
        try {
          account = (await save.mutateAsync(false)).account;
        } catch (error) {
          setConfirmation(null);
          throw error;
        }
      }
      const path = { accountId: account.id };
      if (action === "generate")
        return runOperation(signal => result(
          api.generateAlipayAccountApplicationKey({
            path,
            body: { revision: account.revision },
            signal,
          }),
        ));
      if (action === "regenerate")
        return runOperation(signal => result(
          api.regenerateAlipayAccountApplicationKey({
            path,
            body: {
              revision: account.revision,
              change_id: keyChangeId,
              base_fingerprint: account.application_key_fingerprint!,
            },
            signal,
          }),
        ));
      const pending = account.pending_application_key;
      if (!pending) throw new Error("没有待启用的应用密钥。");
      const body = { revision: account.revision, change_id: pending.change_id };
      return action === "activate"
        ? runOperation(signal => result(
            api.activateAlipayAccountApplicationKey({
              path,
              body: { ...body, platform_public_key: activationKey.trim() },
              signal,
            }),
          ))
        : runOperation(signal => result(api.discardAlipayAccountApplicationKey({ path, body, signal })));
    },
    onSuccess: async ({ data }, action) => {
      setConfirmation(null);
      setActivationKey("");
      clearActivationDraft();
      if (action === "discard" || action === "activate" ||
          (action === "regenerate" && !data.pending_application_key))
        setKeyChangeId(crypto.randomUUID());
      await accepted(
        data,
        action === "activate"
          ? "新应用密钥已启用"
          : action === "discard"
            ? "已放弃待启用密钥"
            : "应用密钥已保存，请把应用公钥上传到支付宝",
      );
    },
  });
  const remove = useMutation({
    networkMode: "always",
    retry: false,
    onError: handleWriteError,
    onMutate: () => { completedNavigation.current = false; },
    mutationFn: async () => {
      try {
        return await runOperation(signal => result(
          api.deleteAlipayAccount({
            path: { accountId: saved!.id },
            body: { revision: saved!.revision },
            signal,
          }),
        ));
      } catch (error) {
        if (error instanceof ApiError && error.status === 404 && error.code === "alipay_account_not_found") return null;
        throw error;
      }
    },
    onSuccess: leaveDeletedAccount,
  });
  function leaveDeletedAccount() {
    clear();
    clearActivationDraft();
    setConfirmation(null);
    completedNavigation.current = true;
    queryClient.removeQueries({ queryKey: alipayAccountKey(saved!.id) });
    void queryClient.invalidateQueries({ queryKey: alipayAccountsKey });
    void queryClient.invalidateQueries({ queryKey: ["settings"] });
    if (onBack) onBack();
    else void navigate("/settings/accounts");
  }
  const saving = save.isPending || creation.isPending;
  const primarySaveLabel = saving
    ? "正在保存…"
    : creating
      ? readyToCheck
        ? "创建并测试连接"
        : tabbed
          ? "创建账号并继续"
          : "创建账号"
      : readyToCheck
        ? "保存并测试连接"
        : "保存配置";
  const saveError = saved ? save.error : creation.error;
  const busy = saving || key.isPending || remove.isPending || check.isPending || reload.isPending;
  const refreshLocked = busy || decoding || !!creation.recovery;
  useEffect(() => {
    onRefreshLockChange?.(refreshLocked);
    return () => onRefreshLockChange?.(false);
  }, [onRefreshLockChange, refreshLocked]);
  const requiresReview = needsReload !== null || review !== null;
  const editingBlocked = busy || requiresReview || !!creation.recovery;
  const canStickySave =
    !overlay &&
    !historical &&
    saved !== null &&
    showFormActions &&
    !creation.recovery &&
    !needsReload &&
    !review;

  function resetAccountDraft() {
    setDraft(accountConfiguration(saved));
    setPrivateKey("");
    setSavedMessage("");
  }

  useFormSaveShortcut(
    canStickySave && dirty && !editingBlocked && !decoding,
    () => {
      form.current?.requestSubmit();
    },
  );
  const navigation = useOperationNavigation(creation.isPending || !!creation.recovery,
    () => !creationConfirmed.current && (creation.isBusy() || !!creation.recovery));
  // A confirmed create/delete may navigate before React Query clears isPending.
  useOverlayCloseGuard(() => decoding || (busy && !completedNavigation.current));
  const errors = saveError instanceof ApiError ? saveError.fields : {};
  const activationKeyError = key.error instanceof ApiError ? key.error.fields.platform_public_key : undefined;
  useEffect(() => {
    if (saving || !errors.private_key) return;
    setPrivateKeyOpen(true);
  }, [errors.private_key, saving]);
  useEffect(() => {
    if (saving || !saveError || creation.recovery || focusedSaveError.current === saveError) return;
    const invalid = form.current?.querySelector<HTMLElement>(
      '[aria-invalid="true"]',
    );
    if (!invalid) return;
    const nextPanel = invalid.closest<HTMLElement>("[data-account-panel]")?.dataset.accountPanel;
    if (tabbed && nextPanel && panel !== nextPanel) {
      setPanel(nextPanel);
      return;
    }
    focusedSaveError.current = saveError;
    requestAnimationFrame(() => { if (invalid.isConnected) invalid.focus(); });
  }, [saveError, saving, tabbed, privateKeyOpen, panel, creation.recovery]);
  useEffect(() => {
    if (key.isPending || !activationKeyError) return;
    if (tabbed) setPanel("application");
    requestAnimationFrame(() => form.current?.querySelector<HTMLElement>("#alipay-activation-key")?.focus());
  }, [activationKeyError, key.isPending, tabbed]);
  function change<T extends keyof typeof draft>(
    field: T,
    value: (typeof draft)[T],
  ) {
    if (!saved && !creation.reset()) return;
    setDraft((previous) => ({ ...previous, [field]: value }));
    setSavedMessage("");
    save.reset();
    key.reset();
    check.reset();
    setInitialCheckFailure(undefined);
  }
  function submitSave(checkAfter: boolean) {
    if (editingBlocked || decoding || historical) return;
    completedNavigation.current = false;
    check.reset();
    if (saved) { save.mutate(checkAfter); return; }
    const input: AlipayAccountInput = {
      ...draft, environment: "PRODUCTION", name: draft.name.trim(),
      code_payload: draft.code_payload.trim() || null, app_id: draft.app_id.trim() || null,
      platform_public_key: draft.platform_public_key.trim() || null,
      ...(privateKey.trim() ? { private_key: privateKey.trim() } : {}),
    };
    creation.submit({ body: { ...input, operation_id: creationKey(input) }, checkAfter });
  }
  function saveDraft() {
    if (editingBlocked) return;
    const owningForm = form.current;
    if (!owningForm) return;
    if (!owningForm.reportValidity()) {
      invalidDraftField.current = owningForm.querySelector<HTMLElement>(
        "input:invalid, textarea:invalid, select:invalid",
      );
      return;
    }
    submitSave(false);
  }
  const error = saveError || key.error || remove.error;
  const pending = historical ? null : saved?.pending_application_key;
  const platformKeyError = pending ? activationKeyError : errors.platform_public_key;
  const checkResult = historical ? null : check.data?.data ?? (!dirty ? saved?.last_check : null);
  const lastCheck = historical ? null : check.data?.data ?? saved?.last_check;
  const checkFailure = historical ? undefined : check.error?.message ?? initialCheckFailure;
  const setupGaps = saved ? [
    !saved.app_id && { label: "App ID", panel: "application", field: "alipay-app-id" },
    !saved.application_public_key && { label: "应用密钥", panel: "application", field: "alipay-app-id" },
    !saved.platform_public_key && { label: "支付宝公钥", panel: "application", field: "alipay-platform-key" },
    !saved.code_payload && { label: "收款码", panel: "collection", field: null },
  ].filter((gap): gap is { label: string; panel: string; field: string | null } => !!gap) : [];
  const collectionReady = saved?.health?.collection_ready === true;
  const showSetupNotice = !historical && (!saved || setupGaps.length > 0 || (saved.enabled && !collectionReady));
  const setupStatus = !saved ? "先创建支付宝账号" : setupGaps.length ? "待补充：" + setupGaps.map(gap => gap.label).join("、")
    : "暂不可收款";
  const editorBody = (
    <>
      {onBack && (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <h2 className="text-lg font-medium">
            {saved?.name ?? "添加支付宝账号"}
          </h2>
          <Button variant="ghost" disabled={creation.isPending} onClick={() => creation.recovery ? setLeavingCreation(true) : onBack()}>
            返回账号列表
          </Button>
        </div>
      )}
      {tabbed && (
        <div className="mobile-tabs-scroll">
          <TabsList aria-label="支付宝账号配置分组">
            {accountSections
              .filter(([value]) => value !== "usage" || saved !== null)
              .map(([value, sectionLabel]) => (
                <TabsTrigger key={value} value={value}>
                  {sectionLabel}
                </TabsTrigger>
              ))}
          </TabsList>
        </div>
      )}
      <ErrorNotice error={requiresReview || creation.recovery ? null : error} />
      {creation.recovery && <>
        <OperationRecoveryNotice heading="创建结果待确认" operationId={creation.recovery.body.operation_id} error={creation.error} conflict={creation.conflict} />
        <OverlayActions><Button type="button" disabled={creation.isPending || creation.conflict}
          onClick={() => creation.recovery && creation.submit(creation.recovery)}>
          {creation.isPending && <Spinner aria-hidden="true" data-icon="inline-start" />}
          {creation.isPending ? "正在重试…" : "重试上一次操作"}
        </Button></OverlayActions>
      </>}
      {needsReload && !review && <Alert role="alert" className="rounded-xl px-4 py-3">
        <AlertTitle>{needsReload === "unknown" ? "操作结果待核对" : "账号配置已在其他页面或设备中更新"}</AlertTitle>
        <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
          <span className="min-w-0">{needsReload === "unknown" ? "你的输入已保留。请重新读取账号，核对操作是否完成后再继续。" : "你的修改已保留，重新读取后可继续操作。"}</span>
          <Button variant="outline" size="sm" className="shrink-0 self-start sm:self-center" disabled={busy} onClick={() => reload.mutate()}>
            {reload.isPending && <Spinner aria-hidden="true" data-icon="inline-start" />}
            {reload.isPending ? "正在读取…" : "重新读取账号"}
          </Button>
        </AlertDescription>
      </Alert>}
      {review && <Card>
        <CardHeader><CardTitle>账号配置存在不同修改</CardTitle><CardDescription>选择要保留的配置，核对后再保存。</CardDescription></CardHeader>
        <CardContent><FieldGroup>
          {review.conflicts.map(conflict => <Field key={conflict.field}>
            <FieldTitle>{accountFieldLabels[conflict.field]}</FieldTitle>
            <FieldDescription className="whitespace-pre-wrap break-all">服务器值：{typeof conflict.remote === "boolean" ? conflict.remote ? "开启" : "关闭" : conflict.remote || "未填写"}</FieldDescription>
            <FieldDescription className="whitespace-pre-wrap break-all">我的值：{typeof conflict.local === "boolean" ? conflict.local ? "开启" : "关闭" : conflict.local || "未填写"}</FieldDescription>
            {!!review.account.pending_application_key && ["app_id", "platform_public_key", "private_key"].includes(conflict.field) && <FieldDescription>服务器有待启用密钥，请先采用服务器配置，再处理该密钥。</FieldDescription>}
            <ToggleGroup aria-label={accountFieldLabels[conflict.field] + "冲突处理"} variant="outline" spacing={0} className="max-w-full flex-wrap"
              value={choices[conflict.field] ? [choices[conflict.field]!] : []} onValueChange={value => {
                const next = value[0];
                setChoices(previous => ({ ...previous, [conflict.field]: next === "local" || next === "remote" ? next : undefined }));
              }}>
              <ToggleGroupItem value="local" disabled={!!review.account.pending_application_key && ["app_id", "platform_public_key", "private_key"].includes(conflict.field)}>保留我的修改</ToggleGroupItem>
              <ToggleGroupItem value="remote">采用服务器值</ToggleGroupItem>
            </ToggleGroup>
          </Field>)}
        </FieldGroup></CardContent>
        <CardFooter><Button disabled={review.conflicts.some(conflict => !choices[conflict.field])} onClick={() => {
          const configuration = { ...review.draft };
          for (const conflict of review.conflicts) {
            if (conflict.field !== "private_key") Object.assign(configuration, {
              [conflict.field]: choices[conflict.field] === "local" ? conflict.local : conflict.remote,
            });
          }
          applyReload(review.account, configuration, choices.private_key !== "remote" && !!privateKey);
        }}>应用核对结果</Button></CardFooter>
      </Card>}
      <ErrorNotice error={reload.error} />
      {historical && (
        <Alert className="rounded-xl px-4 py-3">
          <Info aria-hidden="true" />
          <AlertTitle>旧版测试账号已停用</AlertTitle>
          <AlertDescription className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between sm:gap-4">
            <span className="min-w-0">历史记录仍可查看。请添加状态为“已上线”的支付宝应用账号用于收款和查账。</span>
            <Link
              to="/settings/accounts/new"
              className={cn(
                buttonVariants({ variant: "outline", size: "xs" }),
                "shrink-0 self-start no-underline hover:no-underline sm:self-center",
              )}
            >
              添加支付宝账号
            </Link>
          </AlertDescription>
        </Alert>
      )}
      {showSetupNotice && (saved && setupGaps.length > 0 ? (() => {
        const readinessSteps = [
          {
            key: "name",
            label: "1. 账号名称",
            done: Boolean(saved.name),
            panel: "basic",
            field: "alipay-name",
          },
          {
            key: "app_id",
            label: "2. App ID",
            done: Boolean(saved.app_id),
            panel: "application",
            field: "alipay-app-id",
          },
          {
            key: "app_key",
            label: "3. 应用密钥",
            done: Boolean(saved.application_public_key),
            panel: "application",
            field: "alipay-app-id",
          },
          {
            key: "platform_key",
            label: "4. 支付宝公钥",
            done: Boolean(saved.platform_public_key),
            panel: "application",
            field: "alipay-platform-key",
          },
          {
            key: "code",
            label: "5. 收款码",
            done: Boolean(saved.code_payload),
            panel: "collection",
            field: null,
          },
        ] as const;
        const remainingCount = readinessSteps.filter((step) => !step.done).length;
        return (
        <Card size="sm" role="status" data-account-readiness>
          <CardHeader>
            <CardTitle className="flex flex-wrap items-center gap-2 text-sm">
              <span>配置就绪度</span>
              <StatusPill tone="warning">
                还差 {remainingCount} 项
              </StatusPill>
            </CardTitle>
            <CardDescription>
              补齐以下配置并通过查账测试后即可接收新订单{dirty ? "（当前有未保存修改）" : ""}。
            </CardDescription>
          </CardHeader>
          <CardContent>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
              {readinessSteps.map((step) => (
                <Button
                  key={step.key}
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={busy}
                  onClick={() => {
                    if (tabbed) setPanel(step.panel);
                    requestAnimationFrame(() => {
                      const target = step.field
                        ? document.getElementById(step.field)
                        : form.current?.querySelector<HTMLElement>(
                            '[data-account-collection] input, [data-account-collection] button',
                          );
                      target?.focus();
                      target?.scrollIntoView({ block: "nearest" });
                    });
                  }}
                  className={cn(
                    "h-auto justify-start gap-2 rounded-lg px-3 py-2 text-left text-xs font-normal",
                    step.done
                      ? "border-emerald-500/25 bg-emerald-500/5 text-foreground"
                      : "border-dashed text-muted-foreground hover:text-foreground",
                  )}
                >
                  {step.done ? (
                    <CheckCircle2 className="size-3.5 shrink-0 text-emerald-600 dark:text-emerald-400" aria-hidden="true" />
                  ) : (
                    <Circle className="size-3.5 shrink-0 text-amber-500" aria-hidden="true" />
                  )}
                  <span className="min-w-0 truncate">{step.label}</span>
                </Button>
              ))}
            </div>
          </CardContent>
        </Card>
        );
      })() : (
        <Alert role="status" className="rounded-xl px-4 py-3">
          <Info aria-hidden="true" />
          <AlertTitle>{setupStatus}</AlertTitle>
          <AlertDescription
            className={cn(
              "flex flex-col gap-2",
              saved && "sm:flex-row sm:items-center sm:justify-between sm:gap-4",
            )}
          >
            {!saved ? (
              <span>填写账号名称并创建，再生成应用密钥、配置支付宝应用和收款码。</span>
            ) : (
              <>
                <span className="min-w-0">
                  请查看运行状态，核对查账连接和最近一次查账结果。
                  {dirty ? "（以上为已保存的配置，当前修改尚未保存。）" : ""}
                </span>
                <Link
                  global
                  to="/system"
                  className={cn(
                    buttonVariants({ variant: "outline", size: "xs" }),
                    "shrink-0 self-start no-underline hover:no-underline sm:self-center",
                  )}
                >
                  查看运行状态
                </Link>
              </>
            )}
          </AlertDescription>
        </Alert>
      ))}
      {savedMessage && (
        <Alert role="status" className="rounded-xl px-4 py-3">
          <CheckCircle2 aria-hidden="true" />
          <AlertTitle>{savedMessage}</AlertTitle>
        </Alert>
      )}
      {(checkFailure || checkResult?.ok === false || check.isPending) && (
        <Alert
          role="status"
          variant={
            !check.isPending && (checkFailure || checkResult?.ok === false)
              ? "destructive"
              : "default"
          }
        >
          <AlertTitle>
            {check.isPending
              ? "正在测试查账连接…"
              : checkFailure || checkResult?.ok === false
                ? "连接测试未通过"
                : "连接测试通过"}
          </AlertTitle>
          {!check.isPending && <AlertDescription>
            {checkFailure ?? checkResult?.message}
            {(checkFailure || checkResult?.ok === false) && (
              <p>账号配置已保留。修正应用信息后保存，或直接重新测试连接。</p>
            )}
          </AlertDescription>}
        </Alert>
      )}
      <form
        id={formId}
        ref={form}
        className="min-w-0"
        onInvalidCapture={event => {
          if (!tabbed || !(event.target instanceof HTMLElement)) return;
          const nextPanel = event.target.closest<HTMLElement>("[data-account-panel]")?.dataset.accountPanel;
          if (nextPanel && nextPanel !== panel) {
            event.preventDefault(); setPanel(nextPanel);
            const field = event.target; requestAnimationFrame(() => { if (field.isConnected) field.focus(); });
          }
        }}
        onSubmit={(event) => {
          event.preventDefault();
          submitSave(readyToCheck);
        }}
      >
        <FieldSet disabled={editingBlocked || historical}>
          <FieldLegend className="sr-only">支付宝账号信息</FieldLegend>
          <Card className={tabbed && panel === "usage" ? "hidden" : undefined}>
            <CardHeader hidden={tabbed && panel !== "basic"}>
              <CardTitle>账号信息</CardTitle>
              <CardDescription>
                收款码、App ID
                和密钥应属于同一个支付宝收款账号。经营码也可以使用。
              </CardDescription>
            </CardHeader>
            <CardContent>
              <FieldGroup>
                <AccountPanel tabbed={tabbed} value="basic">
                <FieldGroup>
                <Field data-invalid={!!errors.name} data-disabled={editingBlocked || historical || undefined}>
                  <FieldLabel htmlFor="alipay-name">账号名称</FieldLabel>
                  <Input
                    id="alipay-name"
                    name="name"
                    value={draft.name}
                    onChange={(event) =>
                      change("name", event.currentTarget.value)
                    }
                    required
                    maxLength={80}
                    placeholder="例如：主收款账号"
                    aria-invalid={!!errors.name}
                    aria-describedby={errors.name ? "alipay-name-error" : undefined}
                  />
                  {errors.name && <FieldError id="alipay-name-error">{errors.name}</FieldError>}
                </Field>
                <Field orientation="horizontal" className="settings-toggle-card" data-disabled={editingBlocked || historical || undefined}>
                  <FieldContent className="min-w-0">
                    <FieldLabel htmlFor="alipay-enabled">接收新订单</FieldLabel>
                    <FieldDescription>
                      {saved?.configured ? "暂停只影响新订单，已有订单继续查账。" : "完成配置并通过查账后生效。"}
                    </FieldDescription>
                  </FieldContent>
                  <Switch
                    id="alipay-enabled"
                    checked={draft.enabled}
                    onCheckedChange={(value) => change("enabled", value)}
                  />
                </Field>
                </FieldGroup>
                </AccountPanel>
                <AccountPanel tabbed={tabbed} value="application">
                <FieldSet data-account-application>
                  <FieldLegend>开放平台应用</FieldLegend>
                  <FieldDescription>
                    请使用状态为“已上线”的支付宝应用；“开发中”的应用无法查账。
                  </FieldDescription>
                  <Field data-invalid={!!errors.app_id} data-disabled={editingBlocked || historical || !!pending || undefined}>
                    <FieldLabel htmlFor="alipay-app-id">
                      App ID
                    </FieldLabel>
                    <Input
                      id="alipay-app-id"
                      name="app_id"
                      value={draft.app_id}
                      maxLength={64}
                      disabled={!!pending}
                      onChange={(event) =>
                        change("app_id", event.currentTarget.value)
                      }
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      aria-invalid={!!errors.app_id}
                      aria-describedby={errors.app_id ? "alipay-app-id-error" : undefined}
                    />
                    {errors.app_id && <FieldError id="alipay-app-id-error">{errors.app_id}</FieldError>}
                  </Field>
                  <Separator />
                  {pending && <Alert role="alert">
                    <AlertTitle>新应用密钥待启用</AlertTitle>
                    <AlertDescription>当前仍使用原密钥。上传下面的待启用应用公钥，再填入支付宝提供的公钥并验证启用。</AlertDescription>
                  </Alert>}
                  {(pending?.public_key || saved?.application_public_key) && !privateKey.trim() ? (
                    <AccountPublicKeyField value={pending?.public_key ?? saved!.application_public_key!}
                      title={pending ? "待启用应用公钥" : "应用公钥"} copyLabel={pending ? "复制待启用应用公钥" : "复制应用公钥"} />
                  ) : (
                    <Field>
                      <FieldTitle>应用公钥</FieldTitle>
                      <FieldDescription>
                        {privateKey.trim() ? "保存导入的应用私钥后，这里会显示对应的应用公钥。" : saved ? "生成应用密钥后，将应用公钥上传到支付宝。" : tabbed ? "先填写账号名称，点击“创建账号并继续”，再生成应用密钥。" : "先填写账号名称并保存草稿，再点击“生成应用密钥”。"}
                      </FieldDescription>
                    </Field>
                  )}
                  {!historical && <div className="flex min-w-0 flex-wrap items-center gap-2" data-account-key-actions>
                    {!pending && !privateKey.trim() && <Button type="button" variant="outline"
                      className="h-auto max-w-full whitespace-normal py-1.5" disabled={editingBlocked || !saved}
                      onClick={() => saved?.application_public_key ? setConfirmation("regenerate") : key.mutate("generate")}>
                      <KeyRound data-icon="inline-start" />{dirty ? "保存并" : ""}{saved?.application_public_key ? "更换应用密钥" : "生成应用密钥"}
                    </Button>}
                    {saved && <a data-external-link href={alipayApplicationUrl(draft.app_id)} target="_blank" rel="noopener noreferrer"
                      className={cn(buttonVariants({ variant: "outline" }), "h-auto max-w-full whitespace-normal py-1.5")}>打开支付宝应用管理</a>}
                  </div>}
                  <Field data-invalid={!!platformKeyError} data-disabled={editingBlocked || historical || undefined}>
                    <FieldLabel htmlFor={pending ? "alipay-activation-key" : "alipay-platform-key"}>
                      {pending ? "新的支付宝公钥" : "支付宝公钥"}
                    </FieldLabel>
                    <Textarea
                      id={pending ? "alipay-activation-key" : "alipay-platform-key"}
                      name={pending ? "activation_platform_public_key" : "platform_public_key"}
                      rows={4}
                      className="settings-long-text"
                      value={pending ? activationKey : draft.platform_public_key}
                      onChange={(event) => {
                        if (pending) {
                          setActivationKey(event.currentTarget.value);
                          key.reset();
                        } else change("platform_public_key", event.currentTarget.value);
                      }}
                      maxLength={16384}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      aria-invalid={!!platformKeyError}
                      aria-describedby={
                        platformKeyError
                          ? "alipay-platform-key-hint alipay-platform-key-error"
                          : "alipay-platform-key-hint"
                      }
                    />
                    <FieldDescription id="alipay-platform-key-hint">
                      上传应用公钥后，将支付宝提供的“支付宝公钥”填到这里。
                    </FieldDescription>
                    {platformKeyError && (
                      <FieldError id="alipay-platform-key-error">{platformKeyError}</FieldError>
                    )}
                  </Field>
                  {pending && <div className="flex flex-wrap gap-2">
                    <Button type="button" disabled={editingBlocked || dirty || !activationKey.trim()} onClick={() => key.mutate("activate")}>验证并启用</Button>
                    <Button type="button" variant="outline" disabled={editingBlocked || dirty} onClick={() => setConfirmation("discard")}>放弃新密钥</Button>
                  </div>}
                  <FieldDescription>应用私钥保存在服务器，无需上传到支付宝。</FieldDescription>
                </FieldSet>
                {!pending && !historical && <Collapsible open={privateKeyOpen} onOpenChange={setPrivateKeyOpen} className="flex min-w-0 flex-col">
                  <CollapsibleTrigger
                    render={<Button type="button" variant="outline" className="h-auto max-w-full justify-between whitespace-normal py-1.5" />}
                  >
                    <span className="min-w-0">导入已有应用私钥（可选）</span>
                    <ChevronDown aria-hidden="true" data-icon="inline-end" className={cn("transition-transform duration-(--motion-fast) ease-(--motion-ease-move) motion-reduce:transition-none", privateKeyOpen && "rotate-180")} />
                  </CollapsibleTrigger>
                  <FieldDescription className="mt-2">推荐由系统生成应用密钥；仅使用自己已有的密钥时才需要导入。</FieldDescription>
                  <CollapsibleContent>
                    <Field className="pt-4" data-invalid={!!errors.private_key} data-disabled={editingBlocked || historical || undefined}>
                      <FieldLabel htmlFor="alipay-private-key">
                        应用私钥（可选）
                      </FieldLabel>
                      <Textarea
                        id="alipay-private-key"
                        name="private_key"
                        autoFocus
                        className="settings-long-text"
                        rows={4}
                        value={privateKey}
                        onChange={(event) => {
                          if (!saved && !creation.reset()) return;
                          setPrivateKey(event.currentTarget.value);
                          save.reset();
                        }}
                        maxLength={16384}
                        autoComplete="off"
                        autoCorrect="off"
                        autoCapitalize="none"
                        spellCheck={false}
                        aria-invalid={!!errors.private_key}
                        aria-describedby={
                          errors.private_key
                            ? "alipay-private-key-hint alipay-private-key-error"
                            : "alipay-private-key-hint"
                        }
                      />
                      <FieldDescription id="alipay-private-key-hint">
                        留空会保留当前密钥；没有密钥时，可点击上方“生成应用密钥”。出于安全考虑，保存后不再显示私钥明文。
                      </FieldDescription>
                      {errors.private_key && (
                        <FieldError id="alipay-private-key-error">{errors.private_key}</FieldError>
                      )}
                    </Field>
                  </CollapsibleContent>
                </Collapsible>}
                </AccountPanel>
                <AccountPanel tabbed={tabbed} value="collection">
                <FieldSet data-account-collection>
                  <FieldLegend>收款码</FieldLegend>
                  {!historical && <FieldDescription>
                    支持支付宝收款码或经营码。可以先保存草稿，填写收款码后再接收订单。
                  </FieldDescription>}
                  {historical ? <Field>
                    <FieldLabel htmlFor={formId + "-historical-code"}>支付宝收款码内容</FieldLabel>
                    <Textarea
                      id={formId + "-historical-code"}
                      value={draft.code_payload}
                      readOnly
                      rows={2}
                      spellCheck={false}
                      autoComplete="off"
                      placeholder="未配置收款码"
                    />
                  </Field> : <CollectionCodeField
                    key={(saved?.id ?? "new") + ":" + (saved?.revision ?? 0)}
                    defaultValue={draft.code_payload}
                    onDecoded={() => {}}
                    onValueChange={(value) => change("code_payload", value)}
                    onPendingChange={setDecoding}
                    disabled={editingBlocked}
                    required={false}
                    error={errors.code_payload}
                  />}
                </FieldSet>
                </AccountPanel>
              </FieldGroup>
            </CardContent>
            {!historical && (
            <AccountFormFooter tabbed={tabbed} hideOnMobile={canStickySave && dirty}>
              {showFormActions && !creation.recovery && (
              <OverlayActions className={tabbed ? "w-full" : "justify-end"}>
              {tabbed ? (
                <>
                  <DropdownMenu onOpenChange={open => { if (open) invalidDraftField.current = null; }}>
                    <DropdownMenuTrigger render={<Button type="button" variant="outline" size="icon" aria-label="更多账号操作" disabled={editingBlocked} />}>
                      <MoreHorizontal aria-hidden="true" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" side="top" aria-label="更多账号操作"
                      finalFocus={() => invalidDraftField.current?.isConnected
                        ? invalidDraftField.current
                        : !form.current?.contains(document.activeElement)}>
                      <DropdownMenuGroup>
                        <DropdownMenuItem disabled={editingBlocked || decoding || (!dirty && !!saved)} onClick={saveDraft}>
                          保存草稿
                        </DropdownMenuItem>
                        {saved && savedReadyToCheck && <DropdownMenuItem disabled={editingBlocked || dirty} onClick={() => check.mutate(saved.id)}>
                          <RefreshCw aria-hidden="true" />重新测试连接
                        </DropdownMenuItem>}
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>
                  <Button form={formId} type="submit" className="h-auto min-h-8 min-w-0 whitespace-normal py-1.5 max-sm:flex-1" disabled={editingBlocked || decoding || (!saved && creation.conflict)}>
                    {saving && <Spinner data-icon="inline-start" />}
                    <span className="min-w-0">{primarySaveLabel}</span>
                  </Button>
                </>
              ) : (
                <>
                  {saved && savedReadyToCheck && (
                    <Button
                      type="button"
                      variant="ghost"
                      disabled={editingBlocked || dirty}
                      onClick={() => check.mutate(saved.id)}
                    >
                      <RefreshCw data-icon="inline-start" />
                      重新测试连接
                    </Button>
                  )}
                  <Button
                    type="button"
                    variant="outline"
                    disabled={editingBlocked || decoding || (!dirty && !!saved)}
                    onClick={saveDraft}
                  >
                    保存草稿
                  </Button>
                  <Button form={formId} type="submit" disabled={editingBlocked || decoding || (!saved && creation.conflict)}>
                    {saving && <Spinner data-icon="inline-start" />}
                    <span className="min-w-0">{primarySaveLabel}</span>
                  </Button>
                </>
              )}
              </OverlayActions>
              )}
            </AccountFormFooter>
            )}
          </Card>
        </FieldSet>
        {canStickySave && (
          <StickyDirtyBar
            dirty={dirty}
            pending={saving}
            disabled={editingBlocked || decoding}
            formId={formId}
            onReset={resetAccountDraft}
            saveLabel={primarySaveLabel}
            className="mt-4"
          />
        )}
      </form>
      <OperationNavigationDialog
        navigation={leavingCreation ? { blocked: true, hasDrafts: dirty, stay: () => setLeavingCreation(false),
          proceed: onLeave => { onLeave(); clear(); onBack?.(); } } : navigation}
        operationId={creation.submitted?.body.operation_id} pending={creation.isPending}
        finalFocus={() => form.current} onLeave={() => creation.stopWaiting()}
      />
      {saved && (
        <AccountPanel tabbed={tabbed} value="usage">
        <Card data-account-usage-card data-settings-summary>
          <CardHeader data-settings-summary-header>
            <CardTitle>使用情况</CardTitle>
            <CardDescription>核对实时查账健康度、最近连接测试与已分配的业务网站。</CardDescription>
            {!historical && <CardAction className="max-w-full">
              <Link global to="/system" className={buttonVariants({ variant: "outline", size: "sm" })}>查看运行状态</Link>
            </CardAction>}
          </CardHeader>
          <CardContent className="flex min-w-0 flex-col gap-4">
            <div className="settings-metric-grid">
              <div className="settings-metric-tile">
                <span className="settings-metric-label">账号状态</span>
                <div className="pt-0.5">
                  <StatusPill tone={accountStateTone(saved)}>
                    {accountState(saved)}
                  </StatusPill>
                </div>
              </div>
              <div className="settings-metric-tile">
                <span className="settings-metric-label">查账连接</span>
                <div className="pt-0.5">
                  <StatusPill tone={accountHealthTone(saved)}>
                    {accountHealth(saved)}
                  </StatusPill>
                </div>
              </div>
              {!historical && (
                <div className="settings-metric-tile">
                  <span className="settings-metric-label">收款状态</span>
                  <div className="pt-0.5">
                    <StatusPill tone={setupGaps.length ? "warning" : !saved.enabled ? "neutral" : collectionReady ? "success" : "warning"}>
                      {setupGaps.length ? "配置未完成" : !saved.enabled ? "已暂停新订单" : collectionReady ? "当前可收款" : "暂不可收款"}
                    </StatusPill>
                  </div>
                </div>
              )}
              <div className="settings-metric-tile">
                <span className="settings-metric-label">最后更新</span>
                <span className="settings-metric-value">{dateTime(saved.updated_at)}</span>
              </div>
            </div>
            {lastCheck && (
              <div className="flex min-w-0 flex-col gap-1 rounded-lg border bg-muted/20 px-3.5 py-2.5">
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-medium text-foreground">最近连接测试</span>
                    <StatusPill tone={lastCheck.ok ? "success" : "danger"}>
                      {lastCheck.ok ? "通过" : "未通过"}
                    </StatusPill>
                  </div>
                  <time className="text-xs text-muted-foreground tabular-nums" dateTime={lastCheck.checked_at}>
                    {dateTime(lastCheck.checked_at)}
                  </time>
                </div>
                <p className="text-xs leading-relaxed text-muted-foreground">{lastCheck.message}</p>
              </div>
            )}
            {dirty && <p className="text-sm text-muted-foreground">以上为已保存的配置，当前修改尚未保存。</p>}
            <div className="flex min-w-0 flex-col gap-2">
            <p className="text-sm text-muted-foreground">关联网站 · {saved.sites.length} 个</p>
            {saved.sites.length ? (
              <div className="flex flex-wrap gap-2">
                {saved.sites.map((site) => (
                  <Link
                    key={site.client_id}
                    to={"/sites/" + site.client_id + "/settings/collection"}
                    className={cn(buttonVariants({ variant: "outline" }), "h-auto max-w-full whitespace-normal py-1.5")}
                  >
                    {site.name}
                  </Link>
                ))}
              </div>
            ) : (
              <p className="text-sm text-muted-foreground">尚未分配给网站。</p>
            )}
            {!historical && saved.configured && saved.enabled ? (
              <AccountSiteSettings key={saved.id} />
            ) : !historical ? (
              <p className="text-xs text-muted-foreground">
                {saved.configured
                  ? "账号已暂停接收新订单，恢复启用后方可分配给其他网站。"
                  : "补齐开放平台密钥与收款码后，即可分配给业务网站使用。"}
              </p>
            ) : null}
            </div>
            <Separator />
            <Item size="xs" className="px-0">
              <ItemContent className="min-w-0 flex-[1_1_18rem]">
                <ItemTitle>账号删除</ItemTitle>
                <ItemDescription className="line-clamp-none">
                  {saved.deletable ? "未分配给网站且没有收款记录的账号可以删除。" : historical ? "账号已被网站或订单使用，保留历史记录。" : "账号已被网站或订单使用，无法删除。可在“基本信息”中暂停接收新订单。"}
                </ItemDescription>
              </ItemContent>
              <ItemActions>
                <Button
                  variant="destructive"
                  size="sm"
                  disabled={editingBlocked || dirty || !saved.deletable}
                  onClick={() => setConfirmation("delete")}
                >
                  删除账号
                </Button>
              </ItemActions>
            </Item>
          </CardContent>
        </Card>
        </AccountPanel>
      )}
      <AlertDialog
        open={confirmation !== null}
        onOpenChange={(open) => {
          if (!open && !busy) setConfirmation(null);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              {confirmation === "delete"
                ? "删除此支付宝账号？"
                : confirmation === "discard"
                  ? "放弃待启用密钥？"
                  : "生成新的应用密钥？"}
            </AlertDialogTitle>
            <AlertDialogDescription>
              {confirmation === "delete"
                ? "未被使用的账号可以删除。删除后需要重新配置才能使用。"
                : confirmation === "discard"
                  ? "待启用密钥将被丢弃，当前使用的密钥保持不变。"
                  : `${dirty ? "当前修改会一并保存。" : ""}新密钥按此账号保存。上传到支付宝并验证启用后生效。`}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <ErrorNotice error={remove.error || key.error} />
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>取消</AlertDialogCancel>
            <AlertDialogAction
              variant={confirmation === "delete" ? "destructive" : "default"}
              disabled={editingBlocked}
              aria-busy={busy || undefined}
              onClick={(event) => {
                event.preventDefault();
                if (confirmation === "delete") remove.mutate();
                else if (confirmation) key.mutate(confirmation);
              }}
            >
              {busy && <Spinner aria-hidden="true" data-icon="inline-start" />}
              {busy ? "处理中…" : "确认"}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
  return (
    <div className="flex min-w-0 flex-col gap-4" data-alipay-account-editor>
      {tabbed ? (
        <Tabs value={panel} onValueChange={value => { if (value) setPanel(value); }} className="min-w-0 gap-4">
          {editorBody}
        </Tabs>
      ) : editorBody}
    </div>
  );
}
