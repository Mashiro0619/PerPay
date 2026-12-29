import { useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  BookmarkPlusIcon,
  CopyIcon,
  DownloadIcon,
  FileDownIcon,
  FileUpIcon,
  EllipsisIcon,
  Trash2Icon,
  RotateCcwIcon,
} from "lucide-react";
import { queryClient, type Site } from "@/api/client";
import { saveSiteDefaults, siteDefaultsQuery } from "@/lib/site-api";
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
import { Field, FieldError, FieldGroup, FieldLabel } from "@/components/ui/field";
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
import { normalizeSiteDisplay } from "./normalize-display";

const MODAL_COPY = {
  "copy-site": {
    title: "从其他网站复制收银台外观",
    description: "仅复制到草稿，保存后生效。",
  },
  "apply-defaults": {
    title: "套用新站点默认模板",
    description: "仅套用到草稿，保存后生效。",
  },
  "save-defaults": {
    title: "保存为新站点默认外观",
    description: "仅用于新建网站，已有网站不变。",
  },
  "import-json": {
    title: "导入收银台主题 JSON",
    description: "选择文件或粘贴 JSON。仅导入外观，保留图片、文案、链接和主题绑定。",
  },
};

type TemplateModal = keyof typeof MODAL_COPY;
type ImportDraft = { text: string; error?: string; reading?: boolean };

type TemplateFormProps = {
  currentDisplay: SiteCheckoutDisplay;
  onApply: (next: SiteCheckoutDisplay) => void;
  closeModal: () => void;
};

function mergeDisplayTemplate(
  target: SiteCheckoutDisplay,
  source: SiteCheckoutDisplay,
  options: { includeLogo: boolean; includeIdentity: boolean },
): SiteCheckoutDisplay {
  return {
    ...applyCheckoutThemeConfigToDisplay(target, source),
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
  return (
    <div className="flex flex-wrap items-center gap-1.5">
      <Badge variant="outline" className="text-[11px]">
        版式：{layout}
      </Badge>
      <Badge variant="outline" className="text-[11px]">
        主题色：{accent}
      </Badge>
      <Badge variant="outline" className="text-[11px]">
        {display.checkout_logo_png_base64 ? "含自定义 Logo" : "默认图标"}
      </Badge>
    </div>
  );
}

// A pending read must survive closing the form and reopening it for another action.
function useTemplateDefaults(kind: TemplateModal, open: boolean) {
  return useQuery({
    ...siteDefaultsQuery,
    enabled: open && (kind === "save-defaults" || kind === "apply-defaults"),
  });
}

export function CheckoutTemplateMenu({
  currentSiteId,
  currentDisplay,
  disabled = false,
  onApply,
  onResetDefaults,
  resetDisabled = false,
  onDiscard,
}: {
  currentSiteId?: string;
  currentDisplay: SiteCheckoutDisplay;
  disabled?: boolean;
  onApply: (next: SiteCheckoutDisplay) => void;
  onResetDefaults?: () => void;
  resetDisabled?: boolean;
  onDiscard?: () => void;
}) {
  const { sites } = useWorkspace();
  const otherSites = useMemo(
    () => (currentSiteId ? sites.filter((s) => s.client_id !== currentSiteId) : sites),
    [sites, currentSiteId],
  );
  const [dialog, setDialog] = useState({ kind: "copy-site" as TemplateModal, open: false, id: 0 });
  const [savingDefaults, setSavingDefaults] = useState(false);
  const { kind, open } = dialog;
  const copy = MODAL_COPY[kind];
  const defaultsQuery = useTemplateDefaults(kind, open);

  function openModal(kind: TemplateModal) {
    // Reopening during the exit animation must start a fresh form.
    setDialog((current) => ({ kind, open: true, id: current.id + 1 }));
  }

  function closeModal() {
    // Keep the title and fields in place until the closing transition finishes.
    setDialog((prev) => ({ ...prev, open: false }));
  }

  const handleExportJson = () => {
    const content = exportCheckoutThemeJson(currentDisplay);
    const slug = (currentSiteId ?? "checkout-theme").replace(/[^A-Za-z0-9._-]/g, "_");
    triggerBlobDownload(
      new Blob([content], { type: "application/json;charset=utf-8" }),
      `perpay-theme-${slug}.json`,
    );
    toast.add({ title: "已导出外观设置，不含图片、文案和链接", type: "success" });
  };

  const form = { currentDisplay, onApply, closeModal };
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
              aria-label="更多操作"
              title="更多操作"
              className="size-7 shrink-0 justify-center px-0 text-muted-foreground hover:text-foreground sm:w-auto sm:px-2"
            />
          }
        >
          <EllipsisIcon data-icon="inline-start" aria-hidden="true" />
          <span className="hidden sm:inline">更多</span>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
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
          {onDiscard && (
            <>
              <DropdownMenuSeparator />
              <DropdownMenuGroup>
                <DropdownMenuItem variant="destructive" onClick={onDiscard}>
                  <Trash2Icon aria-hidden="true" />
                  放弃全部修改…
                </DropdownMenuItem>
              </DropdownMenuGroup>
            </>
          )}
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog open={open} onOpenChange={(next) => !savingDefaults && !next && closeModal()}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader className="min-w-0 pr-8">
            <DialogTitle className="leading-snug">{copy.title}</DialogTitle>
            <DialogDescription>{copy.description}</DialogDescription>
          </DialogHeader>
          {kind === "import-json" ? (
            <JsonImport key={dialog.id} {...form} />
          ) : (
            <TemplateTransfer
              key={dialog.id}
              {...form}
              kind={kind}
              defaultsQuery={defaultsQuery}
              otherSites={otherSites}
              savingDefaults={savingDefaults}
              setSavingDefaults={setSavingDefaults}
            />
          )}
        </DialogContent>
      </Dialog>
    </>
  );
}

function JsonImport({ currentDisplay, onApply, closeModal }: TemplateFormProps) {
  const importFileRef = useRef<HTMLInputElement>(null);
  const [json, setJson] = useState<ImportDraft>({ text: "" });

  async function readImport(file: File | undefined) {
    if (!file) return;
    if (file.size > 128 * 1024) {
      setJson({ text: json.text, error: "请选择不超过 128 KB 的主题文件。" });
      return;
    }
    // A new selection or paste supersedes this read.
    const pending = { text: json.text, reading: true };
    setJson(pending);
    let next: ImportDraft;
    try {
      next = { text: await file.text() };
    } catch {
      next = { text: pending.text, error: "无法读取主题文件，请重新选择或粘贴 JSON。" };
    }
    setJson((current) => current === pending ? next : current);
  }

  function applyImport() {
    const parsed = parseCheckoutThemeJson(json.text);
    if (!parsed.ok) {
      setJson({ text: json.text, error: parsed.error });
      return;
    }
    onApply(applyCheckoutThemeConfigToDisplay(currentDisplay, parsed.config));
    toast.add({
      title: parsed.name ? `已导入主题「${parsed.name}」` : "已导入主题外观",
      type: "success",
    });
    closeModal();
  }

  return (
    <>
      <div className="flex flex-col gap-3">
        <div className="flex items-center justify-between gap-2">
          <Input
            ref={importFileRef}
            type="file"
            tabIndex={-1}
            aria-label="选择 JSON 主题文件"
            accept="application/json,.json"
            className="sr-only"
            onChange={(event) => {
              void readImport(event.currentTarget.files?.[0]);
              event.currentTarget.value = "";
            }}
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
          value={json.text}
          placeholder='{"schema":"perpay.checkout.theme.v1","config":{...}}'
          className="font-mono text-xs"
          onChange={(event) => setJson({ text: event.target.value })}
        />
        {json.error && <FieldError>{json.error}</FieldError>}
      </div>
      <DialogFooter>
        <Button type="button" variant="outline" onClick={closeModal}>
          取消
        </Button>
        <Button type="button" disabled={json.reading || !json.text.trim()} onClick={applyImport}>
          导入到草稿
        </Button>
      </DialogFooter>
    </>
  );
}

function TemplateTransfer({
  kind,
  defaultsQuery,
  otherSites,
  currentDisplay,
  onApply,
  closeModal,
  savingDefaults,
  setSavingDefaults,
}: TemplateFormProps & {
  kind: Exclude<TemplateModal, "import-json">;
  defaultsQuery: ReturnType<typeof useTemplateDefaults>;
  otherSites: readonly Site[];
  savingDefaults: boolean;
  setSavingDefaults: (busy: boolean) => void;
}) {
  const idPrefix = useId();
  const [sourceSiteId, setSourceSiteId] = useState(otherSites[0]?.client_id);
  const [includeLogo, setIncludeLogo] = useState(false);
  const [includeIdentity, setIncludeIdentity] = useState(false);
  const saveDefaults = kind === "save-defaults";
  const usesDefaults = saveDefaults || kind === "apply-defaults";
  const defaults = defaultsQuery.data?.data;
  const selected = otherSites.find((s) => s.client_id === sourceSiteId) ?? otherSites[0];
  const raw = kind === "copy-site" ? selected?.configuration.policy.display : defaults?.policy.display;
  const template = useMemo(() => raw && normalizeSiteDisplay(raw), [raw]);
  const source = saveDefaults ? currentDisplay : template;
  const target = saveDefaults ? template : currentDisplay;

  async function applyTemplate() {
    if (!source || !target) return;
    const display = mergeDisplayTemplate(target, source, { includeLogo, includeIdentity });
    if (!saveDefaults) {
      onApply(display);
      const title = kind === "copy-site" && selected
        ? `已从「${selected.configuration.name}」套用外观`
        : "已载入默认外观";
      toast.add({ title, type: "success" });
      closeModal();
      return;
    }
    if (!defaults) return;
    setSavingDefaults(true);
    try {
      await saveSiteDefaults(defaults.revision, { ...defaults.policy, display });
      toast.add({ title: "已保存为新站点默认外观", type: "success" });
      closeModal();
    } catch (err) {
      void queryClient.invalidateQueries({ queryKey: siteDefaultsQuery.queryKey });
      toast.add({
        title: "保存默认模板失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setSavingDefaults(false);
    }
  }

  const willClearTargetLogo = includeLogo && !source?.checkout_logo_png_base64 &&
    Boolean(target?.checkout_logo_png_base64);
  const optionVerb = saveDefaults ? "保存" : "复制";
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
          {willClearTargetLogo && (
            <p className="text-xs text-warning-foreground">
              来源没有 Logo，继续将清空原有 Logo。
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
        </div>
      </Field>
    </FieldGroup>
  );

  return (
    <>
      {kind === "copy-site" && (
        <div className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor={`${idPrefix}-source-site`}>来源网站</FieldLabel>
            <Select
              value={selected?.client_id ?? ""}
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
          {template && <DisplaySummaryBadges display={template} />}
          {optionFields}
        </div>
      )}

      {usesDefaults && (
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
              {source && <DisplaySummaryBadges display={source} />}
              {optionFields}
            </>
          )}
        </div>
      )}

      <DialogFooter>
        <Button type="button" variant="outline" disabled={savingDefaults} onClick={closeModal}>
          取消
        </Button>
        <Button
          type="button"
          disabled={savingDefaults || !template || (usesDefaults && defaultsQuery.isFetching)}
          onClick={() => void applyTemplate()}
        >
          {saveDefaults ? (
            <ButtonBusyContent pending={savingDefaults}>保存为默认</ButtonBusyContent>
          ) : "套用到草稿"}
        </Button>
      </DialogFooter>
    </>
  );
}
