import { useId, useMemo, useRef, useState } from "react";
import { onlineManager, useInfiniteQuery, useMutation, useQuery } from "@tanstack/react-query";
import { BookmarkPlus, Copy, Download } from "lucide-react";
import {
  api,
  queryClient,
  result,
  type Site,
  type SitePolicy,
} from "@/api/client";
import {
  applyCheckoutDisplayTemplate,
  summarizeCheckoutDisplay,
} from "@/lib/checkout-display-presets";
import { useOperationWait } from "@/hooks/use-operation-wait";
import { useSuccessToast } from "@/components/Feedback";
import { ErrorNotice, Loading } from "@/components/request-state";
import { Empty, EmptyDescription, EmptyHeader, EmptyTitle } from "@/components/admin-empty";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/admin-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  Field,
  FieldDescription,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Spinner } from "@/components/ui/spinner";

type TemplateModal = "copy-site" | "apply-defaults" | "save-defaults" | null;

function DisplaySummaryChips({ display }: { display: SitePolicy["display"] }) {
  const summary = summarizeCheckoutDisplay(display);
  return (
    <div className="flex flex-wrap items-center gap-1.5" data-template-display-summary>
      <Badge variant="outline">版式：{summary.layout}</Badge>
      <Badge variant="outline">品牌色：{summary.accent}</Badge>
      <Badge variant="outline">语言：{summary.locale}</Badge>
      <Badge variant="outline">{summary.hasLogo ? "含自定义 Logo" : "默认图标"}</Badge>
      {summary.localeToggle && <Badge variant="outline">允许切换语言</Badge>}
      {summary.autoReturn !== "关闭" && (
        <Badge variant="outline">自动返回：{summary.autoReturn}</Badge>
      )}
    </div>
  );
}

function CopyOptionsFields({
  idPrefix,
  includeLogo,
  onIncludeLogoChange,
  includeIdentity,
  onIncludeIdentityChange,
  mode,
  disabled = false,
}: {
  idPrefix: string;
  includeLogo: boolean;
  onIncludeLogoChange: (checked: boolean) => void;
  includeIdentity: boolean;
  onIncludeIdentityChange: (checked: boolean) => void;
  mode: "apply" | "save";
  disabled?: boolean;
}) {
  const logoId = `${idPrefix}-logo`;
  const identityId = `${idPrefix}-identity`;
  const verb = mode === "save" ? "保存" : "复制";
  return (
    <FieldSet disabled={disabled}>
      <FieldLegend className="sr-only">套用选项</FieldLegend>
      <FieldGroup>
        <Field orientation="horizontal">
          <Checkbox
            id={logoId}
            checked={includeLogo}
            disabled={disabled}
            onCheckedChange={(checked) => onIncludeLogoChange(Boolean(checked))}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <FieldLabel htmlFor={logoId}>同时{verb}商户 Logo</FieldLabel>
            <FieldDescription>
              {mode === "save"
                ? "取消勾选时保留既有新网站默认 Logo 设置。"
                : "取消勾选时保留当前网站的商户 Logo。"}
            </FieldDescription>
          </div>
        </Field>
        <Field orientation="horizontal">
          <Checkbox
            id={identityId}
            checked={includeIdentity}
            disabled={disabled}
            onCheckedChange={(checked) => onIncludeIdentityChange(Boolean(checked))}
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <FieldLabel htmlFor={identityId}>
              同时{verb}收银台名称与帮助链接
            </FieldLabel>
            <FieldDescription>
              {mode === "save"
                ? "默认不覆盖新网站默认模板中的收银台名称与帮助链接。"
                : "默认保留当前网站专属的收银台名称与帮助链接，避免误覆盖。"}
            </FieldDescription>
          </div>
        </Field>
      </FieldGroup>
    </FieldSet>
  );
}

export function CheckoutDisplayTemplateActions({
  currentSiteId,
  currentDisplay,
  disabled,
  onApplyToDraft,
}: {
  currentSiteId: string;
  currentDisplay: SitePolicy["display"];
  disabled: boolean;
  onApplyToDraft: (nextDisplay: SitePolicy["display"], sourceLabel: string) => void;
}) {
  const idPrefix = useId();
  const [modal, setModal] = useState<TemplateModal>(null);
  const [selectedSiteId, setSelectedSiteId] = useState("");
  const [includeLogo, setIncludeLogo] = useState(true);
  const [includeIdentity, setIncludeIdentity] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const cancelSaveRef = useRef<HTMLButtonElement | null>(null);
  const wait = useOperationWait();
  const setSuccess = useSuccessToast();

  const sitesQuery = useInfiniteQuery({
    queryKey: ["checkout-display-template-sites"],
    initialPageParam: null as string | null,
    queryFn: ({ pageParam, signal }) => result(api.listSites({
      query: { limit: 100, ...(pageParam ? { after: pageParam } : {}) },
      signal,
    })),
    getNextPageParam: (page) => page.page.next_cursor ?? undefined,
    enabled: modal === "copy-site",
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const defaultsQuery = useQuery({
    queryKey: ["site-defaults"],
    queryFn: ({ signal }) => result(api.getSiteDefaults({ signal })),
    enabled: modal === "apply-defaults" || modal === "save-defaults",
    staleTime: 0,
    refetchOnWindowFocus: false,
  });

  const otherSites = useMemo<Site[]>(
    () =>
      (sitesQuery.data?.pages.flatMap((page) => page.data) ?? []).filter(
        (site) => site.client_id !== currentSiteId && !site.deleted_at,
      ),
    [sitesQuery.data, currentSiteId],
  );

  const effectiveSiteId = useMemo(() => {
    if (selectedSiteId && otherSites.some((site) => site.client_id === selectedSiteId)) {
      return selectedSiteId;
    }
    return otherSites[0]?.client_id ?? "";
  }, [otherSites, selectedSiteId]);

  const selectedSite = useMemo(
    () => otherSites.find((site) => site.client_id === effectiveSiteId) ?? null,
    [otherSites, effectiveSiteId],
  );

  const siteSelectItems = useMemo(
    () =>
      otherSites.map((site) => ({
        value: site.client_id,
        label: `${site.configuration.name}（${site.api_client_id}）`,
      })),
    [otherSites],
  );

  const saveDefaults = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: () => {
      if (!onlineManager.isOnline() || !navigator.onLine) {
        throw new Error("网络已断开，新网站默认样式未保存。恢复连接后请重试。");
      }
      return wait(async (signal) => {
        const latest = await result(api.getSiteDefaults({ signal }));
        const nextPolicy: SitePolicy = {
          ...latest.data.policy,
          display: applyCheckoutDisplayTemplate(
            latest.data.policy.display,
            currentDisplay,
            { includeLogo, includeIdentity },
          ),
        };
        return result(
          api.updateSiteDefaults({
            body: { revision: latest.data.revision, policy: nextPolicy },
            signal,
          }),
        );
      });
    },
    onSuccess: (response) => {
      queryClient.setQueryData(["site-defaults"], { data: response.data });
      setModal(null);
      setSuccess("已保存为新网站默认样式");
    },
  });

  function openModal(next: Exclude<TemplateModal, null>) {
    setIncludeLogo(true);
    setIncludeIdentity(false);
    saveDefaults.reset();
    setModal(next);
  }

  function handleApplyFromSite() {
    if (!selectedSite) return;
    const next = applyCheckoutDisplayTemplate(
      currentDisplay,
      selectedSite.configuration.policy.display,
      { includeLogo, includeIdentity },
    );
    onApplyToDraft(next, `「${selectedSite.configuration.name}」`);
    setModal(null);
  }

  function handleApplyFromDefaults() {
    const defaults = defaultsQuery.data?.data;
    if (!defaults) return;
    const next = applyCheckoutDisplayTemplate(
      currentDisplay,
      defaults.policy.display,
      { includeLogo, includeIdentity },
    );
    onApplyToDraft(next, "新网站默认样式");
    setModal(null);
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              ref={triggerRef}
              type="button"
              variant="outline"
              size="sm"
              className="max-sm:size-8 max-sm:gap-0! max-sm:px-0!"
              disabled={disabled}
              data-checkout-template-trigger
            />
          }
        >
          <Copy data-icon="inline-start" aria-hidden="true" />
          <span className="hidden sm:inline">样式模板</span>
          <span className="sr-only sm:hidden">样式模板</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => openModal("copy-site")}>
              <Copy aria-hidden="true" />
              从其他网站复制外观…
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => openModal("apply-defaults")}>
              <Download aria-hidden="true" />
              套用新网站默认样式…
            </DropdownMenuItem>
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={() => openModal("save-defaults")}>
              <BookmarkPlus aria-hidden="true" />
              保存为新网站默认样式…
            </DropdownMenuItem>
          </DropdownMenuGroup>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        open={modal === "copy-site"}
        onOpenChange={(open) => {
          if (!open) setModal(null);
        }}
      >
        <DialogContent
          kind="form"
          finalFocus={() => triggerRef.current}
          data-checkout-template-dialog="copy-site"
        >
          <DialogHeader>
            <DialogTitle>从其他网站复制外观</DialogTitle>
            <DialogDescription>
              将其他网站的版式、品牌色、模块开关与提示文案套用到当前草稿；预览核对后再点击「保存配置」生效。
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ErrorNotice
              error={sitesQuery.error}
              retry={() => void sitesQuery.refetch()}
            />
            {sitesQuery.isPending ? (
              <Loading label="正在读取网站列表…" />
            ) : otherSites.length === 0 ? (
              <Empty>
                <EmptyHeader>
                  <EmptyTitle>暂无可复制的其他网站</EmptyTitle>
                  <EmptyDescription>
                    当前仅有这一个业务网站；你也可以选择「套用新网站默认样式」。
                  </EmptyDescription>
                </EmptyHeader>
              </Empty>
            ) : (
              <FieldGroup>
                <Field>
                  <FieldLabel>来源网站</FieldLabel>
                  <Select
                    items={siteSelectItems}
                    value={effectiveSiteId}
                    onValueChange={(value) => setSelectedSiteId(value ?? "")}
                  >
                    <SelectTrigger aria-label="选择来源网站">
                      <SelectValue />
                    </SelectTrigger>
                    <SelectContent>
                      <SelectGroup>
                        {siteSelectItems.map((item) => (
                          <SelectItem key={item.value} value={item.value}>
                            {item.label}
                          </SelectItem>
                        ))}
                      </SelectGroup>
                    </SelectContent>
                  </Select>
                </Field>
                {sitesQuery.hasNextPage && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="self-start"
                    disabled={sitesQuery.isFetching}
                    onClick={() => void sitesQuery.fetchNextPage()}
                  >
                    {sitesQuery.isFetchingNextPage ? "正在加载网站…" : "加载更多网站"}
                  </Button>
                )}
                {selectedSite && (
                  <DisplaySummaryChips
                    display={selectedSite.configuration.policy.display}
                  />
                )}
                <CopyOptionsFields
                  idPrefix={`${idPrefix}-copy`}
                  includeLogo={includeLogo}
                  onIncludeLogoChange={setIncludeLogo}
                  includeIdentity={includeIdentity}
                  onIncludeIdentityChange={setIncludeIdentity}
                  mode="apply"
                />
              </FieldGroup>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setModal(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={!selectedSite}
              onClick={handleApplyFromSite}
            >
              套用到当前草稿
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <Dialog
        open={modal === "apply-defaults"}
        onOpenChange={(open) => {
          if (!open) setModal(null);
        }}
      >
        <DialogContent
          kind="form"
          finalFocus={() => triggerRef.current}
          data-checkout-template-dialog="apply-defaults"
        >
          <DialogHeader>
            <DialogTitle>套用新网站默认样式</DialogTitle>
            <DialogDescription>
              将「新网站默认设置」中的收银台外观套用到当前草稿，不会立即保存。
            </DialogDescription>
          </DialogHeader>
          <DialogBody>
            <ErrorNotice
              error={defaultsQuery.error}
              retry={() => void defaultsQuery.refetch()}
            />
            {defaultsQuery.isPending ? (
              <Loading label="正在读取新网站默认设置…" />
            ) : defaultsQuery.data ? (
              <FieldGroup>
                <DisplaySummaryChips
                  display={defaultsQuery.data.data.policy.display}
                />
                <CopyOptionsFields
                  idPrefix={`${idPrefix}-apply-defaults`}
                  includeLogo={includeLogo}
                  onIncludeLogoChange={setIncludeLogo}
                  includeIdentity={includeIdentity}
                  onIncludeIdentityChange={setIncludeIdentity}
                  mode="apply"
                />
              </FieldGroup>
            ) : null}
          </DialogBody>
          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              onClick={() => setModal(null)}
            >
              取消
            </Button>
            <Button
              type="button"
              disabled={!defaultsQuery.data}
              onClick={handleApplyFromDefaults}
            >
              套用到当前草稿
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      <AlertDialog
        open={modal === "save-defaults"}
        onOpenChange={(open, event) => {
          if (!open) {
            if (saveDefaults.isPending) {
              event.cancel();
              return;
            }
            setModal(null);
          }
        }}
      >
        <AlertDialogContent
          initialFocus={cancelSaveRef}
          finalFocus={() => triggerRef.current}
          data-checkout-template-dialog="save-defaults"
        >
          <AlertDialogHeader>
            <AlertDialogTitle>保存为新网站默认样式？</AlertDialogTitle>
            <AlertDialogDescription>
              将使用当前工作台中的收银台外观更新「新网站默认设置」中的展示模板，仅应用于后续新建的业务网站；订单与通知默认策略保持不变。
            </AlertDialogDescription>
          </AlertDialogHeader>
          <div className="flex flex-col gap-3">
            <DisplaySummaryChips display={currentDisplay} />
            <CopyOptionsFields
              idPrefix={`${idPrefix}-save-defaults`}
              includeLogo={includeLogo}
              onIncludeLogoChange={setIncludeLogo}
              includeIdentity={includeIdentity}
              onIncludeIdentityChange={setIncludeIdentity}
              mode="save"
              disabled={saveDefaults.isPending}
            />
            <ErrorNotice error={saveDefaults.error} />
          </div>
          <AlertDialogFooter>
            <AlertDialogCancel
              ref={cancelSaveRef}
              disabled={saveDefaults.isPending}
            >
              取消
            </AlertDialogCancel>
            <AlertDialogAction
              disabled={saveDefaults.isPending}
              onClick={() => {
                if (!saveDefaults.isPending) saveDefaults.mutate();
              }}
            >
              {saveDefaults.isPending && (
                <Spinner aria-hidden="true" data-icon="inline-start" />
              )}
              确认保存为默认样式
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}
