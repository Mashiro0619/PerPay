import { useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BookmarkPlusIcon,
  CopyIcon,
  DownloadIcon,
  FileDownIcon,
  FileUpIcon,
  LayersIcon,
  PaletteIcon,
  RotateCcwIcon,
} from "lucide-react";
import { api, queryClient, result, type Site } from "@/api/client";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Field, FieldDescription, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { useWorkspace } from "@/context/workspace";
import { triggerBlobDownload } from "@/lib/download";
import {
  applyCheckoutThemeConfigToDisplay,
  CHECKOUT_BRAND_ACCENT_LABELS,
  CHECKOUT_DESKTOP_LAYOUT_LABELS,
  exportCheckoutThemeJson,
  parseCheckoutThemeJson,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import { CHECKOUT_LOCALE_LABELS } from "../../../../src/shared/checkout-i18n";
import { normalizeSiteDisplay } from "./normalize-display";

type TemplateModal = "copy-site" | "apply-defaults" | "save-defaults" | "import-json" | null;

function mergeDisplayTemplate(
  target: SiteCheckoutDisplay,
  source: SiteCheckoutDisplay,
  options: { includeLogo: boolean; includeIdentity: boolean },
): SiteCheckoutDisplay {
  return {
    ...source,
    checkout_logo_png_base64: options.includeLogo
      ? source.checkout_logo_png_base64
      : target.checkout_logo_png_base64,
    checkout_name: options.includeIdentity ? source.checkout_name : target.checkout_name,
    checkout_help_url: options.includeIdentity ? source.checkout_help_url : target.checkout_help_url,
    checkout_help_label: options.includeIdentity
      ? source.checkout_help_label
      : target.checkout_help_label,
  };
}

function DisplaySummaryBadges({ display }: { display: SiteCheckoutDisplay }) {
  const layout =
    CHECKOUT_DESKTOP_LAYOUT_LABELS[display.checkout_desktop_layout] ??
    display.checkout_desktop_layout;
  const accent =
    display.checkout_brand_color ??
    CHECKOUT_BRAND_ACCENT_LABELS[display.checkout_brand_accent] ??
    display.checkout_brand_accent;
  const locale = CHECKOUT_LOCALE_LABELS[display.checkout_locale] ?? display.checkout_locale;
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge variant="outline" className="text-[11px]">
        版式：{layout}
      </Badge>
      <Badge variant="outline" className="text-[11px]">
        主题色：{accent}
      </Badge>
      <Badge variant="outline" className="text-[11px]">
        语言：{locale}
      </Badge>
      <Badge variant="outline" className="text-[11px]">
        {display.checkout_logo_png_base64 ? "含自定义 Logo" : "默认图标"}
      </Badge>
    </div>
  );
}

/**
 * Multi-site Checkout Studio theme & template actions:
 * - Open Theme Library
 * - Copy appearance from another site
 * - Apply / Save global new-site default template
 * - Export / Import theme JSON
 * - Reset to system defaults
 */
export function CheckoutTemplateMenu({
  currentSiteId,
  currentDisplay,
  disabled = false,
  onApply,
  onResetDefaults,
  resetDisabled = false,
  onOpenThemeLibrary,
}: {
  currentSiteId?: string;
  currentDisplay: SiteCheckoutDisplay;
  disabled?: boolean;
  onApply: (next: SiteCheckoutDisplay) => void;
  onResetDefaults?: () => void;
  resetDisabled?: boolean;
  onOpenThemeLibrary?: () => void;
}) {
  const idPrefix = useId();
  const importFileRef = useRef<HTMLInputElement>(null);
  const { sites } = useWorkspace();
  const otherSites = useMemo(
    () => (currentSiteId ? sites.filter((s) => s.client_id !== currentSiteId) : sites),
    [sites, currentSiteId],
  );

  const [modal, setModal] = useState<TemplateModal>(null);
  const lastModalRef = useRef<Exclude<TemplateModal, null>>("copy-site");
  if (modal) lastModalRef.current = modal;
  const activeModal = modal ?? lastModalRef.current;
  const [sourceSiteId, setSourceSiteId] = useState<string>("");
  const [includeLogo, setIncludeLogo] = useState(false);
  const [includeIdentity, setIncludeIdentity] = useState(false);
  const [savingDefaults, setSavingDefaults] = useState(false);
  const [jsonInput, setJsonInput] = useState("");
  const [jsonError, setJsonError] = useState<string | null>(null);

  const defaultsQuery = useQuery({
    queryKey: ["site-defaults"],
    enabled: modal === "apply-defaults" || modal === "save-defaults",
    queryFn: ({ signal }) => result(api.getSiteDefaults({ signal })),
  });

  const selectedSourceSite: Site | undefined = useMemo(
    () => otherSites.find((s) => s.client_id === sourceSiteId) ?? otherSites[0],
    [otherSites, sourceSiteId],
  );

  const openModal = (next: Exclude<TemplateModal, null>) => {
    setIncludeLogo(false);
    setIncludeIdentity(false);
    setJsonError(null);
    if (next === "copy-site") {
      setSourceSiteId(otherSites[0]?.client_id ?? "");
    } else if (next === "import-json") {
      setJsonInput("");
    }
    setModal(next);
  };

  const handleExportJson = () => {
    const content = exportCheckoutThemeJson(currentDisplay, currentDisplay.checkout_name);
    const slug = (currentSiteId ?? "checkout-theme").replace(/[^A-Za-z0-9._-]/g, "_");
    triggerBlobDownload(
      new Blob([content], { type: "application/json;charset=utf-8" }),
      `perpay-theme-${slug}.json`,
    );
    toast.add({ title: "已导出收银台主题 JSON", type: "success" });
  };

  const handleImportJsonFile = async (file: File | undefined) => {
    if (!file) return;
    if (file.size > 128 * 1024) {
      setJsonError("主题 JSON 文件超过 128 KB 限制。");
      return;
    }
    const text = await file.text();
    setJsonInput(text);
    setJsonError(null);
  };

  const handleApplyImportJson = () => {
    const parsed = parseCheckoutThemeJson(jsonInput);
    if (!parsed.ok) {
      setJsonError(parsed.error);
      return;
    }
    const next = applyCheckoutThemeConfigToDisplay(currentDisplay, parsed.config, null);
    onApply(next);
    toast.add({
      title: parsed.name ? `已导入主题「${parsed.name}」` : "已导入 JSON 主题配置",
      description: "已载入草稿并保留当前站点名称、Logo 与帮助链接。",
      type: "success",
    });
    setModal(null);
  };

  const handleApplyFromSite = () => {
    if (!selectedSourceSite) return;
    const sourceDisplay = normalizeSiteDisplay(selectedSourceSite.configuration.policy.display);
    onApply(mergeDisplayTemplate(currentDisplay, sourceDisplay, { includeLogo, includeIdentity }));
    toast.add({
      title: `已从「${selectedSourceSite.configuration.name}」套用外观`,
      type: "success",
    });
    setModal(null);
  };

  const handleApplyDefaults = () => {
    const defaultsData = defaultsQuery.data?.data;
    if (!defaultsData) return;
    const sourceDisplay = normalizeSiteDisplay(defaultsData.policy.display);
    onApply(mergeDisplayTemplate(currentDisplay, sourceDisplay, { includeLogo, includeIdentity }));
    toast.add({
      title: "已套用新站点默认外观模板",
      type: "success",
    });
    setModal(null);
  };

  const handleSaveAsDefaults = async () => {
    const defaultsData = defaultsQuery.data?.data;
    if (!defaultsData) return;
    setSavingDefaults(true);
    try {
      const targetDisplay = normalizeSiteDisplay(defaultsData.policy.display);
      const nextDisplay = mergeDisplayTemplate(targetDisplay, currentDisplay, {
        includeLogo,
        includeIdentity,
      });
      const res = await result(
        api.updateSiteDefaults({
          body: {
            revision: defaultsData.revision,
            policy: {
              ...defaultsData.policy,
              display: nextDisplay,
            },
          },
        }),
      );
      queryClient.setQueryData(["site-defaults"], res);
      toast.add({
        title: "已保存为新站点默认外观",
        description: "后续新建业务网站将默认沿用此收银台外观。",
        type: "success",
      });
      setModal(null);
    } catch (err) {
      void queryClient.invalidateQueries({ queryKey: ["site-defaults"] });
      toast.add({
        title: "保存默认模板失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setSavingDefaults(false);
    }
  };

  const sourceLogoBase64 =
    activeModal === "copy-site"
      ? (selectedSourceSite?.configuration.policy.display.checkout_logo_png_base64 ?? null)
      : activeModal === "apply-defaults"
        ? (defaultsQuery.data?.data.policy.display.checkout_logo_png_base64 ?? null)
        : (currentDisplay.checkout_logo_png_base64 ?? null);
  const targetLogoBase64 =
    activeModal === "save-defaults"
      ? (defaultsQuery.data?.data.policy.display.checkout_logo_png_base64 ?? null)
      : (currentDisplay.checkout_logo_png_base64 ?? null);
  const willClearTargetLogo = includeLogo && !sourceLogoBase64 && Boolean(targetLogoBase64);

  const optionVerb = activeModal === "save-defaults" ? "保存" : "复制";
  const optionFields = (
    <FieldGroup>
      <Field orientation="horizontal" className="items-start gap-2.5">
        <Checkbox
          id={`${idPrefix}-logo`}
          checked={includeLogo}
          disabled={savingDefaults}
          onCheckedChange={(c) => setIncludeLogo(Boolean(c))}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <FieldLabel htmlFor={`${idPrefix}-logo`} className="cursor-pointer text-[13px]">
            同时{optionVerb}商户 Logo
          </FieldLabel>
          <FieldDescription className="text-xs">
            {activeModal === "save-defaults"
              ? "默认不覆盖新站点默认模板中的 Logo。"
              : "默认保留当前网站已上传的 Logo，避免误清空。"}
          </FieldDescription>
          {willClearTargetLogo && (
            <p className="text-xs text-warning-foreground">
              来源未配置自定义 Logo，勾选后将清空目标已有 Logo。
            </p>
          )}
        </div>
      </Field>
      <Field orientation="horizontal" className="items-start gap-2.5">
        <Checkbox
          id={`${idPrefix}-identity`}
          checked={includeIdentity}
          disabled={savingDefaults}
          onCheckedChange={(c) => setIncludeIdentity(Boolean(c))}
        />
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <FieldLabel htmlFor={`${idPrefix}-identity`} className="cursor-pointer text-[13px]">
            同时{optionVerb}收银台名称与帮助链接
          </FieldLabel>
          <FieldDescription className="text-xs">
            {activeModal === "save-defaults"
              ? "默认不覆盖新站点默认模板中的名称与帮助链接。"
              : "默认保留当前网站专属名称与客服链接，避免误覆盖。"}
          </FieldDescription>
        </div>
      </Field>
    </FieldGroup>
  );

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={disabled}
              aria-label="主题与模板"
              title="主题与模板"
              className="size-7 shrink-0 justify-center px-0 text-muted-foreground hover:text-foreground sm:w-auto sm:px-2"
            />
          }
        >
          <LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
          <span className="hidden sm:inline">主题与模板</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          {onOpenThemeLibrary && (
            <>
              <DropdownMenuGroup>
                <DropdownMenuItem onClick={onOpenThemeLibrary}>
                  <PaletteIcon aria-hidden="true" />
                  管理收银台主题库…
                </DropdownMenuItem>
              </DropdownMenuGroup>
              <DropdownMenuSeparator />
            </>
          )}
          <DropdownMenuGroup>
            {otherSites.length > 0 && (
              <DropdownMenuItem onClick={() => openModal("copy-site")}>
                <CopyIcon aria-hidden="true" />
                从其他网站复制外观
              </DropdownMenuItem>
            )}
            {currentSiteId && (
              <>
                <DropdownMenuItem onClick={() => openModal("apply-defaults")}>
                  <DownloadIcon aria-hidden="true" />
                  套用新站点默认模板
                </DropdownMenuItem>
                <DropdownMenuItem onClick={() => openModal("save-defaults")}>
                  <BookmarkPlusIcon aria-hidden="true" />
                  保存为新站点默认
                </DropdownMenuItem>
              </>
            )}
          </DropdownMenuGroup>
          <DropdownMenuSeparator />
          <DropdownMenuGroup>
            <DropdownMenuItem onClick={handleExportJson}>
              <FileDownIcon aria-hidden="true" />
              导出主题 JSON
            </DropdownMenuItem>
            <DropdownMenuItem onClick={() => openModal("import-json")}>
              <FileUpIcon aria-hidden="true" />
              导入主题 JSON…
            </DropdownMenuItem>
          </DropdownMenuGroup>
          {onResetDefaults && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem disabled={resetDisabled} onClick={onResetDefaults}>
                  <RotateCcwIcon aria-hidden="true" />
                  恢复默认外观
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={modal !== null} onOpenChange={(o) => !savingDefaults && !o && setModal(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="min-w-0 pr-8">
            <DialogTitle className="leading-snug">
              {activeModal === "copy-site"
                ? "从其他网站复制收银台外观"
                : activeModal === "apply-defaults"
                  ? "套用新站点默认模板"
                  : activeModal === "import-json"
                    ? "导入收银台主题 JSON"
                    : "保存为新站点默认外观"}
            </DialogTitle>
            <DialogDescription>
              {activeModal === "copy-site"
                ? "将所选网站的收银台外观载入当前草稿，保存前可随时预览调整。"
                : activeModal === "apply-defaults"
                  ? "从全局「查账与默认」配置载入收银台外观模板到当前草稿。"
                  : activeModal === "import-json"
                    ? "选择之前导出的 JSON 主题文件或直接粘贴内容，导入时会自动保留站点名称与 Logo。"
                    : "仅更新全局默认收银台外观，不影响其他已创建网站的现有配置。"}
            </DialogDescription>
          </DialogHeader>

          {activeModal === "import-json" && (
            <div className="flex flex-col gap-3">
              <div className="flex items-center justify-between gap-2">
                <Input
                  ref={importFileRef}
                  type="file"
                  tabIndex={-1}
                  aria-label="选择 JSON 主题文件"
                  accept="application/json,.json"
                  className="sr-only"
                  onChange={(e) => void handleImportJsonFile(e.target.files?.[0])}
                />
                <Button
                  type="button"
                  variant="outline"
                  size="xs"
                  onClick={() => importFileRef.current?.click()}
                >
                  <FileUpIcon data-icon="inline-start" aria-hidden="true" />
                  选择 JSON 文件
                </Button>
                <span className="text-[11px] text-muted-foreground">支持 perpay.checkout.theme.v1</span>
              </div>
              <Textarea
                rows={7}
                aria-label="主题 JSON 内容"
                value={jsonInput}
                placeholder='{"schema":"perpay.checkout.theme.v1","config":{...}}'
                className="font-mono text-xs"
                onChange={(e) => {
                  setJsonInput(e.target.value);
                  if (jsonError) setJsonError(null);
                }}
              />
              {jsonError && <FieldError>{jsonError}</FieldError>}
            </div>
          )}

          {activeModal === "copy-site" && (
            <div className="flex flex-col gap-4">
              <Field>
                <FieldLabel htmlFor={`${idPrefix}-source-site`}>来源网站</FieldLabel>
                <Select
                  value={selectedSourceSite?.client_id ?? ""}
                  items={otherSites.map((s) => ({
                    value: s.client_id,
                    label: s.configuration.name,
                  }))}
                  onValueChange={(v) => {
                    if (typeof v === "string") setSourceSiteId(v);
                  }}
                >
                  <SelectTrigger id={`${idPrefix}-source-site`} className="w-full">
                    <SelectValue placeholder="选择来源网站" />
                  </SelectTrigger>
                  <SelectContent align="start" alignItemWithTrigger={false}>
                    <SelectGroup>
                      {otherSites.map((s) => (
                        <SelectItem key={s.client_id} value={s.client_id}>
                          {s.configuration.name}
                        </SelectItem>
                      ))}
                    </SelectGroup>
                  </SelectContent>
                </Select>
              </Field>
              {selectedSourceSite && (
                <DisplaySummaryBadges
                  display={normalizeSiteDisplay(selectedSourceSite.configuration.policy.display)}
                />
              )}
              {optionFields}
            </div>
          )}

          {(activeModal === "apply-defaults" || activeModal === "save-defaults") && (
            <div className="flex min-h-40 flex-col gap-4">
              {defaultsQuery.isPending ? (
                <div className="flex flex-col gap-3">
                  <Skeleton className="h-16 w-full rounded-lg" />
                  <Skeleton className="h-20 w-full rounded-lg" />
                </div>
              ) : defaultsQuery.error || !defaultsQuery.data?.data ? (
                <div className="flex items-center justify-between gap-2 rounded-lg border border-danger-foreground/25 bg-danger/20 px-3 py-2.5 text-xs text-danger-foreground">
                  <span>读取新站点默认模板失败，请重试。</span>
                  <Button
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={defaultsQuery.isFetching}
                    onClick={() => void defaultsQuery.refetch()}
                  >
                    重试
                  </Button>
                </div>
              ) : (
                <>
                  <DisplaySummaryBadges
                    display={
                      activeModal === "save-defaults"
                        ? currentDisplay
                        : normalizeSiteDisplay(defaultsQuery.data.data.policy.display)
                    }
                  />
                  {optionFields}
                </>
              )}
            </div>
          )}

          <DialogFooter>
            <Button
              type="button"
              variant="outline"
              disabled={savingDefaults}
              onClick={() => setModal(null)}
            >
              取消
            </Button>
            {activeModal === "import-json" ? (
              <Button
                type="button"
                disabled={!jsonInput.trim()}
                onClick={handleApplyImportJson}
              >
                导入到草稿
              </Button>
            ) : activeModal === "copy-site" ? (
              <Button
                type="button"
                disabled={!selectedSourceSite}
                onClick={handleApplyFromSite}
              >
                套用到草稿
              </Button>
            ) : activeModal === "apply-defaults" ? (
              <Button
                type="button"
                disabled={defaultsQuery.isFetching || !defaultsQuery.data?.data}
                onClick={handleApplyDefaults}
              >
                套用到草稿
              </Button>
            ) : (
              <Button
                type="button"
                disabled={savingDefaults || defaultsQuery.isFetching || !defaultsQuery.data?.data}
                onClick={() => void handleSaveAsDefaults()}
              >
                <ButtonBusyContent pending={savingDefaults}>保存为默认</ButtonBusyContent>
              </Button>
            )}
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  );
}
