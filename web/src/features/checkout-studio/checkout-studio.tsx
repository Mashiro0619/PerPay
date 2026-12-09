import { useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  CheckIcon,
  ExpandIcon,
  ImageIcon,
  LayoutGridIcon,
  ListOrderedIcon,
  MonitorIcon,
  MoonIcon,
  MousePointerClickIcon,
  PaletteIcon,
  PlusIcon,
  RotateCcwIcon,
  SaveIcon,
  SmartphoneIcon,
  SlidersHorizontalIcon,
  SunIcon,
  TabletIcon,
  Trash2Icon,
  UnlinkIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { api, queryClient, result } from "@/api/client";
import { Disclosure } from "@/components/disclosure";
import { IntegerInput } from "@/features/sites/site-policy-fields";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Field, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { checkoutAssetAdminUrl } from "@/lib/checkout-asset-upload";
import { processCheckoutLogoFile, useCheckoutLogoBlobUrl } from "@/lib/logo-png";
import { cn } from "cn";
import type {
  CheckoutAssetOwnerType,
  CheckoutAssetVersions,
} from "../../../../src/shared/checkout-asset";
import {
  CHECKOUT_AUTO_RETURN_MAX_SECONDS,
  CHECKOUT_AUTO_RETURN_MIN_SECONDS,
  CHECKOUT_AUTO_RETURN_PRESETS,
  CHECKOUT_BRAND_ACCENT_LABELS,
  CHECKOUT_BRAND_ACCENTS,
  CHECKOUT_BUTTON_STYLE_LABELS,
  CHECKOUT_BUTTON_STYLES,
  CHECKOUT_CARD_STYLE_LABELS,
  CHECKOUT_CARD_STYLES,
  CHECKOUT_CONFIRMED_GUIDE_BODY_MAX_LENGTH,
  CHECKOUT_CONFIRMED_GUIDE_CTA_MAX_LENGTH,
  CHECKOUT_CONFIRMED_GUIDE_TITLE_MAX_LENGTH,
  CHECKOUT_CORNER_STYLES,
  CHECKOUT_DESKTOP_LAYOUT_LABELS,
  CHECKOUT_DESKTOP_LAYOUTS,
  CHECKOUT_FAQ_ANSWER_MAX_LENGTH,
  CHECKOUT_FAQ_MAX_COUNT,
  CHECKOUT_FAQ_QUESTION_MAX_LENGTH,
  CHECKOUT_FONT_STYLES,
  CHECKOUT_FOOTER_TEXT_MAX_LENGTH,
  CHECKOUT_HELP_LABEL_MAX_LENGTH,
  CHECKOUT_HIGHLIGHT_MAX_LENGTH,
  CHECKOUT_HIGHLIGHTS_MAX_COUNT,
  CHECKOUT_LOGO_SHAPE_LABELS,
  CHECKOUT_LOGO_SHAPES,
  CHECKOUT_NOTICE_TONE_LABELS,
  CHECKOUT_NOTICE_TONES,
  CHECKOUT_PAY_HEADING_MAX_LENGTH,
  CHECKOUT_PAYMENT_BLOCK_LABELS,
  CHECKOUT_QR_CENTER_BADGE_LABELS,
  CHECKOUT_QR_CENTER_BADGES,
  CHECKOUT_QR_DOT_STYLE_LABELS,
  CHECKOUT_QR_DOT_STYLES,
  CHECKOUT_QR_FRAME_STYLE_LABELS,
  CHECKOUT_QR_FRAME_STYLES,
  CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH,
  CHECKOUT_STYLE_PRESETS,
  CHECKOUT_SUBTITLE_MAX_LENGTH,
  CHECKOUT_SUMMARY_BLOCK_LABELS,
  CHECKOUT_SURFACE_STYLE_LABELS,
  CHECKOUT_SURFACE_STYLES,
  CHECKOUT_TEXT_MAX_LENGTH,
  CHECKOUT_THEME_MODE_LABELS,
  CHECKOUT_THEME_MODES,
  CHECKOUT_TRUST_BADGE_MAX_LENGTH,
  CHECKOUT_TRUST_BADGES_MAX_COUNT,
  DEFAULT_CHECKOUT_PAYMENT_BLOCKS,
  DEFAULT_CHECKOUT_SUMMARY_BLOCKS,
  DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
  normalizeCheckoutHexColor,
  type CheckoutDesktopLayout,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import { deriveBrandColorPalette } from "../../../../src/shared/checkout-theme-color";
import {
  CHECKOUT_LOCALE_LABELS,
  CHECKOUT_LOCALES,
  RESOLVED_CHECKOUT_LOCALE_LABELS,
  RESOLVED_CHECKOUT_LOCALES,
  type CheckoutLocale,
  type ResolvedCheckoutLocale,
} from "../../../../src/shared/checkout-i18n";
import {
  CHECKOUT_STUDIO_SAMPLE_ORDERS,
  type CheckoutStudioPreviewState,
  type CheckoutStudioTarget,
} from "../../checkout/studio-preview-protocol";
import { CheckoutAssetUploader } from "./checkout-asset-uploader";
import {
  CheckoutPreviewFrame,
  type StudioViewportMode,
} from "./checkout-preview-frame";
import { CheckoutTemplateMenu } from "./checkout-template-menu";
import {
  CheckoutThemeLibraryDialog,
  checkoutThemesKey,
} from "./checkout-theme-library-dialog";
import { normalizeSiteDisplay } from "./normalize-display";

type InspectorTab = "theme" | "layout" | "content";

const INSPECTOR_TABS: ReadonlyArray<{
  readonly id: InspectorTab;
  readonly label: string;
  readonly icon: typeof PaletteIcon;
}> = [
  { id: "theme", label: "主题配色", icon: PaletteIcon },
  { id: "layout", label: "版式素材", icon: LayoutGridIcon },
  { id: "content", label: "积木内容", icon: SlidersHorizontalIcon },
];

const PREVIEW_STATES: ReadonlyArray<{
  readonly value: CheckoutStudioPreviewState;
  readonly label: string;
}> = [
  { value: "UNPAID", label: "待付款" },
  { value: "CONFIRMED", label: "已付款" },
  { value: "EXPIRED", label: "已过期" },
  { value: "DISPUTED", label: "核实中" },
  { value: "CLOSED", label: "已关闭" },
];

const TARGET_ROUTE_MAP: Readonly<
  Record<CheckoutStudioTarget, { readonly tab: InspectorTab; readonly section: string }>
> = {
  brand: { tab: "content", section: "brand" },
  banner: { tab: "layout", section: "assets" },
  notice: { tab: "content", section: "notice" },
  order_meta: { tab: "content", section: "order_meta" },
  breakdown: { tab: "content", section: "order_meta" },
  highlights: { tab: "content", section: "highlights" },
  trust_badges: { tab: "content", section: "trust_badges" },
  faq: { tab: "content", section: "faq" },
  pay_header: { tab: "content", section: "payment_copy" },
  amount: { tab: "content", section: "order_meta" },
  qr: { tab: "layout", section: "qr" },
  instructions: { tab: "content", section: "payment_copy" },
  actions: { tab: "content", section: "payment_copy" },
  confirmed_guide: { tab: "content", section: "terminal" },
  footer: { tab: "content", section: "brand" },
};

function LayoutWireframe({ layout }: { layout: CheckoutDesktopLayout }) {
  if (layout === "split") {
    return (
      <svg viewBox="0 0 64 40" className="h-8 w-full" aria-hidden="true">
        <rect x="1" y="1" width="62" height="38" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.28" />
        <rect x="2" y="2" width="29" height="36" rx="3" fill="currentColor" fillOpacity="0.09" />
        <line x1="32" y1="2" x2="32" y2="38" stroke="currentColor" strokeOpacity="0.22" />
        <rect x="7" y="12" width="16" height="3" rx="1" fill="currentColor" fillOpacity="0.35" />
        <rect x="7" y="18" width="12" height="2" rx="1" fill="currentColor" fillOpacity="0.2" />
        <rect x="41" y="10" width="14" height="14" rx="2" fill="currentColor" fillOpacity="0.35" />
        <rect x="39" y="27" width="18" height="4" rx="1.5" fill="currentColor" fillOpacity="0.5" />
      </svg>
    );
  }
  if (layout === "banner") {
    return (
      <svg viewBox="0 0 64 40" className="h-8 w-full" aria-hidden="true">
        <rect x="6" y="3" width="52" height="34" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.28" />
        <rect x="7" y="4" width="50" height="10" rx="3" fill="currentColor" fillOpacity="0.45" />
        <rect x="10" y="18" width="16" height="3" rx="1" fill="currentColor" fillOpacity="0.3" />
        <rect x="10" y="23" width="12" height="2" rx="1" fill="currentColor" fillOpacity="0.2" />
        <rect x="38" y="17" width="12" height="11" rx="1.5" fill="currentColor" fillOpacity="0.35" />
        <rect x="36" y="30" width="16" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.5" />
      </svg>
    );
  }
  if (layout === "card") {
    return (
      <svg viewBox="0 0 64 40" className="h-8 w-full" aria-hidden="true">
        <rect x="7" y="4" width="50" height="32" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.32" />
        <line x1="8" y1="11" x2="56" y2="11" stroke="currentColor" strokeOpacity="0.2" />
        <rect x="8" y="12" width="21" height="23" fill="currentColor" fillOpacity="0.08" />
        <rect x="11" y="17" width="13" height="2.5" rx="1" fill="currentColor" fillOpacity="0.3" />
        <rect x="37" y="15" width="12" height="11" rx="1.5" fill="currentColor" fillOpacity="0.35" />
        <rect x="35" y="29" width="16" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.5" />
      </svg>
    );
  }
  if (layout === "receipt") {
    return (
      <svg viewBox="0 0 64 40" className="h-8 w-full" aria-hidden="true">
        <rect x="18" y="3" width="28" height="34" rx="2" fill="none" stroke="currentColor" strokeOpacity="0.35" />
        <rect x="18" y="3" width="28" height="3" fill="currentColor" fillOpacity="0.55" />
        <rect x="26" y="9" width="12" height="11" rx="1.5" fill="currentColor" fillOpacity="0.35" />
        <line x1="21" y1="24" x2="43" y2="24" stroke="currentColor" strokeDasharray="2 2" strokeOpacity="0.4" />
        <rect x="22" y="28" width="20" height="2" rx="1" fill="currentColor" fillOpacity="0.28" />
        <rect x="22" y="32" width="14" height="2" rx="1" fill="currentColor" fillOpacity="0.2" />
      </svg>
    );
  }
  return (
    <svg viewBox="0 0 64 40" className="h-8 w-full" aria-hidden="true">
      <rect x="17" y="3" width="30" height="34" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.32" />
      <rect x="26" y="8" width="12" height="12" rx="2" fill="currentColor" fillOpacity="0.38" />
      <rect x="23" y="23" width="18" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.5" />
      <rect x="21" y="29" width="22" height="4" rx="1.5" fill="currentColor" fillOpacity="0.12" />
    </svg>
  );
}

function moveItem<T>(list: readonly T[], index: number, delta: -1 | 1): T[] {
  const next = [...list];
  const target = index + delta;
  if (target < 0 || target >= next.length) return next;
  const [item] = next.splice(index, 1);
  next.splice(target, 0, item!);
  return next;
}

function ColorSwatchDot({ hex }: { hex: string }) {
  return (
    <svg viewBox="0 0 16 16" className="size-3.5 shrink-0 rounded-full ring-1 ring-foreground/15" aria-hidden="true">
      <rect width="16" height="16" rx="8" fill={hex} />
    </svg>
  );
}

export interface CheckoutStudioProps {
  siteId?: string;
  assetOwner?: { readonly ownerType: CheckoutAssetOwnerType; readonly ownerId: string };
  value: Partial<SiteCheckoutDisplay> &
    Pick<
      SiteCheckoutDisplay,
      "checkout_name" | "checkout_help_url" | "checkout_show_product_name"
    >;
  disabled?: boolean;
  dirty?: boolean;
  saving?: boolean;
  inDialog?: boolean;
  onChange: (next: SiteCheckoutDisplay) => void;
  onSave?: () => void;
  onReset?: () => void;
}

export function CheckoutStudio({
  siteId,
  assetOwner,
  value,
  disabled = false,
  dirty = false,
  saving = false,
  inDialog = false,
  onChange,
  onSave,
  onReset,
}: CheckoutStudioProps) {
  const idPrefix = useId();
  const display = useMemo(() => normalizeSiteDisplay(value), [value]);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const inspectorScrollRef = useRef<HTMLDivElement>(null);

  const effectiveAssetOwner = useMemo<{
    readonly ownerType: CheckoutAssetOwnerType;
    readonly ownerId: string;
  }>(
    () =>
      assetOwner ??
      (siteId
        ? { ownerType: "site", ownerId: siteId }
        : { ownerType: "defaults", ownerId: "defaults" }),
    [assetOwner, siteId],
  );

  const [tab, setTab] = useState<InspectorTab>("theme");
  const [previewState, setPreviewState] = useState<CheckoutStudioPreviewState>("UNPAID");
  const [viewport, setViewport] = useState<StudioViewportMode>("desktop");
  const [previewTheme, setPreviewTheme] = useState<"light" | "dark">(() =>
    display.checkout_theme_mode === "dark" ? "dark" : "light",
  );
  const [previewLocale, setPreviewLocale] = useState<ResolvedCheckoutLocale>(() =>
    display.checkout_locale === "zh-TW" || display.checkout_locale === "en"
      ? display.checkout_locale
      : "zh-CN",
  );
  const [sampleId, setSampleId] = useState<string>(CHECKOUT_STUDIO_SAMPLE_ORDERS[0]!.id);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [themeLibraryOpen, setThemeLibraryOpen] = useState(false);
  const [activeTarget, setActiveTarget] = useState<CheckoutStudioTarget | null>(null);
  const [highlightedSection, setHighlightedSection] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);
  const [brandHexInput, setBrandHexInput] = useState<string>(display.checkout_brand_color ?? "");
  const [bgLightInput, setBgLightInput] = useState<string>(display.checkout_bg_color_light ?? "");
  const [bgDarkInput, setBgDarkInput] = useState<string>(display.checkout_bg_color_dark ?? "");

  // Sync hex inputs when draft changes externally (presets / theme library / reset)
  useEffect(() => {
    setBrandHexInput(display.checkout_brand_color ?? "");
  }, [display.checkout_brand_color]);
  useEffect(() => {
    setBgLightInput(display.checkout_bg_color_light ?? "");
  }, [display.checkout_bg_color_light]);
  useEffect(() => {
    setBgDarkInput(display.checkout_bg_color_dark ?? "");
  }, [display.checkout_bg_color_dark]);

  // Sync preview theme when merchant explicitly switches theme_mode to light/dark
  useEffect(() => {
    if (display.checkout_theme_mode === "light" || display.checkout_theme_mode === "dark") {
      setPreviewTheme(display.checkout_theme_mode);
    }
  }, [display.checkout_theme_mode]);

  // Sync preview locale when merchant explicitly switches configured checkout_locale
  useEffect(() => {
    if (
      display.checkout_locale === "zh-CN" ||
      display.checkout_locale === "zh-TW" ||
      display.checkout_locale === "en"
    ) {
      setPreviewLocale(display.checkout_locale);
    }
  }, [display.checkout_locale]);

  const assetsQuery = useQuery({
    queryKey: [
      "checkout-assets",
      effectiveAssetOwner.ownerType,
      effectiveAssetOwner.ownerId,
      display.checkout_theme_id,
    ],
    queryFn: async ({ signal }) => {
      try {
        return await result(
          api.getAdminCheckoutAssetVersions({
            path: {
              ownerType: effectiveAssetOwner.ownerType,
              ownerId: effectiveAssetOwner.ownerId,
            },
            signal,
          }),
        );
      } catch {
        return null;
      }
    },
    retry: false,
  });

  const themesMetaQuery = useQuery({
    queryKey: checkoutThemesKey,
    enabled: Boolean(display.checkout_theme_id),
    queryFn: async ({ signal }) => {
      try {
        return await result(api.listCheckoutThemes({ signal }));
      } catch {
        return null;
      }
    },
    retry: false,
  });

  const boundTheme = useMemo(
    () =>
      display.checkout_theme_id
        ? (themesMetaQuery.data?.data.find((t) => t.theme_id === display.checkout_theme_id) ?? null)
        : null,
    [themesMetaQuery.data, display.checkout_theme_id],
  );

  const ownAssets: CheckoutAssetVersions = assetsQuery.data?.data.own ?? {
    banner_version: null,
    background_version: null,
    support_qr_version: null,
  };
  const effectiveAssets: CheckoutAssetVersions = assetsQuery.data?.data.effective ?? ownAssets;

  const assetUrls = useMemo(
    () => ({
      banner: checkoutAssetAdminUrl(
        effectiveAssetOwner.ownerType,
        effectiveAssetOwner.ownerId,
        "banner",
        effectiveAssets.banner_version,
      ),
      background: checkoutAssetAdminUrl(
        effectiveAssetOwner.ownerType,
        effectiveAssetOwner.ownerId,
        "background",
        effectiveAssets.background_version,
      ),
      support_qr: checkoutAssetAdminUrl(
        effectiveAssetOwner.ownerType,
        effectiveAssetOwner.ownerId,
        "support_qr",
        effectiveAssets.support_qr_version,
      ),
    }),
    [effectiveAssetOwner, effectiveAssets],
  );

  const logoBlobUrl = useCheckoutLogoBlobUrl(display.checkout_logo_png_base64);

  const sampleOrder = useMemo(
    () =>
      CHECKOUT_STUDIO_SAMPLE_ORDERS.find((item) => item.id === sampleId) ??
      CHECKOUT_STUDIO_SAMPLE_ORDERS[0]!,
    [sampleId],
  );

  const customBrandContrast = useMemo(() => {
    if (!display.checkout_brand_color) return null;
    try {
      return deriveBrandColorPalette(display.checkout_brand_color);
    } catch {
      return null;
    }
  }, [display.checkout_brand_color]);

  const patch = (updates: Partial<SiteCheckoutDisplay>) => {
    onChange({ ...display, ...updates });
  };

  const handleSelectTarget = (target: CheckoutStudioTarget) => {
    setActiveTarget(target);
    const route = TARGET_ROUTE_MAP[target];
    setTab(route.tab);
    setHighlightedSection(route.section);
    window.setTimeout(() => {
      const node = inspectorScrollRef.current?.querySelector(
        `[data-inspector-section="${route.section}"]`,
      );
      if (node && typeof node.scrollIntoView === "function") {
        node.scrollIntoView({ behavior: "smooth", block: "nearest" });
      }
    }, 30);
    window.setTimeout(() => {
      setHighlightedSection((curr) => (curr === route.section ? null : curr));
    }, 1800);
  };

  const handleLogoUpload = async (file: File | undefined) => {
    if (!file) return;
    setLogoBusy(true);
    try {
      const base64 = await processCheckoutLogoFile(file);
      patch({ checkout_logo_png_base64: base64 });
      toast.add({ title: "已载入商户 Logo，保存后生效", type: "success" });
    } catch (err) {
      toast.add({
        title: "Logo 处理失败",
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setLogoBusy(false);
      if (logoInputRef.current) logoInputRef.current.value = "";
    }
  };

  const handleResetDefaults = () => {
    onChange({
      ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
      checkout_name: display.checkout_name,
      checkout_help_url: display.checkout_help_url,
      checkout_show_product_name: true,
    });
    toast.add({ title: "已恢复默认收银台外观（保留名称与帮助链接）", type: "success" });
  };

  const refreshAssets = () => {
    void queryClient.invalidateQueries({ queryKey: ["checkout-assets"] });
  };

  const sectionCls = (name: string) =>
    cn(
      "flex flex-col gap-3 rounded-lg border border-border/75 bg-background/60 p-3.5 transition-shadow",
      highlightedSection === name && "ring-2 ring-primary/60",
    );

  return (
    <>
      <div
        className={cn(
          "checkout-studio-workbench grid min-w-0 grid-cols-1 overflow-hidden rounded-xl border border-border bg-card shadow-xs lg:grid-cols-[356px_minmax(0,1fr)] xl:grid-cols-[364px_minmax(0,1fr)]",
          inDialog
            ? "h-full min-h-0 flex-1"
            : "lg:h-[calc(100svh-9.75rem)] lg:min-h-[540px]",
        )}
        data-checkout-studio
      >
        {/* ─── Left Inspector Pane (pinned top bar + tabs + independent scroll) ─── */}
        <aside className="flex min-h-0 flex-col border-b border-border bg-card lg:border-r lg:border-b-0">
          {/* Pinned top action bar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border px-3.5 py-2.5">
            <div className="flex min-w-0 items-center gap-2">
              <span className="truncate text-sm font-semibold text-foreground">
                收银台设计器
              </span>
              {dirty && !disabled && (
                <Badge variant="warning" className="h-5 px-1.5 text-[10.5px]">
                  未保存
                </Badge>
              )}
            </div>
            <div className="flex shrink-0 items-center gap-1.5">
              <CheckoutTemplateMenu
                currentSiteId={siteId}
                currentDisplay={display}
                disabled={disabled}
                onApply={onChange}
                onResetDefaults={handleResetDefaults}
                onOpenThemeLibrary={() => setThemeLibraryOpen(true)}
              />
              {onSave && (
                <>
                  {onReset && dirty && !disabled && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="xs"
                      disabled={saving}
                      onClick={onReset}
                    >
                      放弃
                    </Button>
                  )}
                  <Button
                    type="button"
                    size="xs"
                    disabled={disabled || !dirty || saving}
                    onClick={onSave}
                  >
                    <SaveIcon data-icon="inline-start" aria-hidden="true" />
                    <ButtonBusyContent pending={saving}>保存</ButtonBusyContent>
                  </Button>
                </>
              )}
            </div>
          </div>

          {/* Theme binding status strip */}
          <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border/60 bg-muted/25 px-3.5 py-2 text-xs">
            {display.checkout_theme_id ? (
              <>
                <div className="flex min-w-0 items-center gap-1.5">
                  <PaletteIcon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden="true" />
                  <span className="truncate text-muted-foreground">
                    关联主题：
                    <strong className="font-medium text-foreground">
                      {boundTheme?.name ?? display.checkout_theme_id}
                    </strong>
                  </span>
                </div>
                <div className="flex shrink-0 items-center gap-1">
                  <Button
                    type="button"
                    variant="ghost"
                    size="xs"
                    className="h-6 px-1.5 text-[11px]"
                    onClick={() => setThemeLibraryOpen(true)}
                  >
                    管理
                  </Button>
                  {!disabled && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="size-6"
                      aria-label="解除主题绑定"
                      title="解除主题绑定"
                      onClick={() => patch({ checkout_theme_id: null })}
                    >
                      <UnlinkIcon className="size-3 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              </>
            ) : (
              <>
                <span className="truncate text-muted-foreground">
                  当前为独立自定义外观，可沉淀到主题库多站复用
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  className="h-6 shrink-0 px-2 text-[11px]"
                  onClick={() => setThemeLibraryOpen(true)}
                >
                  <PaletteIcon data-icon="inline-start" aria-hidden="true" />
                  主题库
                </Button>
              </>
            )}
          </div>

          {/* 3-Tab inspector switch */}
          <div
            role="tablist"
            aria-label="设计器检查器分类"
            className="grid shrink-0 grid-cols-3 gap-1 border-b border-border/70 bg-muted/20 p-1.5"
          >
            {INSPECTOR_TABS.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <Button
                  key={item.id}
                  type="button"
                  variant="ghost"
                  size="xs"
                  role="tab"
                  aria-selected={active}
                  onClick={() => setTab(item.id)}
                  className={cn(
                    "h-auto w-full justify-center gap-1.5 rounded-md px-2 py-1.5 text-xs font-medium transition-colors",
                    active
                      ? "bg-background text-foreground shadow-xs hover:bg-background"
                      : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                  )}
                >
                  <Icon className="size-3.5" aria-hidden="true" />
                  <span>{item.label}</span>
                </Button>
              );
            })}
          </div>

          {/* Scrollable inspector controls */}
          <div
            ref={inspectorScrollRef}
            className="flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto p-3.5"
          >
            {/* ═══════════════════ TAB 1: 主题配色 ═══════════════════ */}
            {tab === "theme" && (
              <>
                <section className={sectionCls("presets")} data-inspector-section="presets">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">一键成品皮肤</h3>
                    <span className="text-[11px] text-muted-foreground">点击即刻预览</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {CHECKOUT_STYLE_PRESETS.map((preset) => {
                      const active =
                        display.checkout_desktop_layout === preset.patch.checkout_desktop_layout &&
                        display.checkout_brand_accent === preset.patch.checkout_brand_accent &&
                        display.checkout_brand_color === (preset.patch.checkout_brand_color ?? null) &&
                        display.checkout_surface_style === preset.patch.checkout_surface_style;
                      return (
                        <Button
                          key={preset.id}
                          type="button"
                          variant="ghost"
                          disabled={disabled}
                          aria-pressed={active}
                          onClick={() => patch(preset.patch)}
                          className={cn(
                            "h-auto w-full justify-start gap-2.5 rounded-lg border p-2 text-left font-normal whitespace-normal transition-colors",
                            active
                              ? "border-foreground bg-accent/60 hover:bg-accent/70"
                              : "border-border bg-card hover:bg-muted/40",
                          )}
                        >
                          <svg
                            viewBox="0 0 28 28"
                            className="size-7 shrink-0 rounded-md ring-1 ring-foreground/15"
                            aria-hidden="true"
                          >
                            <rect width="28" height="28" fill={preset.previewSurface} />
                            <rect x="4" y="16" width="20" height="8" rx="3" fill={preset.previewSwatch} />
                            <circle cx="14" cy="9" r="3.5" fill={preset.previewSwatch} fillOpacity="0.35" />
                          </svg>
                          <div className="min-w-0 flex-1">
                            <p className="truncate text-xs font-semibold text-foreground">
                              {preset.name}
                            </p>
                            <p className="truncate text-[10.5px] text-muted-foreground">
                              {preset.summary}
                            </p>
                          </div>
                        </Button>
                      );
                    })}
                  </div>
                </section>

                <section className={sectionCls("theme_mode")} data-inspector-section="theme_mode">
                  <h3 className="text-xs font-semibold text-foreground">默认明暗模式</h3>
                  <div className="grid grid-cols-3 gap-1.5">
                    {CHECKOUT_THEME_MODES.map((mode) => (
                      <Button
                        key={mode}
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={disabled}
                        aria-pressed={display.checkout_theme_mode === mode}
                        onClick={() => patch({ checkout_theme_mode: mode })}
                        className={cn(
                          "h-auto w-full rounded-md border px-2 py-1.5 text-xs font-medium transition-colors",
                          display.checkout_theme_mode === mode
                            ? "border-foreground bg-accent text-foreground hover:bg-accent"
                            : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                        )}
                      >
                        {CHECKOUT_THEME_MODE_LABELS[mode]}
                      </Button>
                    ))}
                  </div>
                  <div className="flex items-center justify-between gap-2 pt-1">
                    <FieldLabel htmlFor={`${idPrefix}-show-theme-toggle`} className="text-xs font-normal text-muted-foreground">
                      允许买家在收银台右上角手动切换浅/深色
                    </FieldLabel>
                    <Switch
                      id={`${idPrefix}-show-theme-toggle`}
                      checked={display.checkout_show_theme_toggle}
                      disabled={disabled}
                      onCheckedChange={(c) => patch({ checkout_show_theme_toggle: Boolean(c) })}
                    />
                  </div>
                </section>

                <section className={sectionCls("colors")} data-inspector-section="colors">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">品牌主色</h3>
                    {display.checkout_brand_color && !disabled && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        onClick={() => patch({ checkout_brand_color: null })}
                        className="h-auto px-1 py-0 text-[11px] font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
                      >
                        清除自定义色
                      </Button>
                    )}
                  </div>
                  <div className="flex flex-wrap gap-1.5">
                    {CHECKOUT_BRAND_ACCENTS.map((accent) => {
                      const active = !display.checkout_brand_color && display.checkout_brand_accent === accent;
                      return (
                        <Button
                          key={accent}
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={disabled}
                          aria-pressed={active}
                          onClick={() =>
                            patch({ checkout_brand_accent: accent, checkout_brand_color: null })
                          }
                          className={cn(
                            "h-auto gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition-colors",
                            active
                              ? "border-foreground bg-accent text-foreground hover:bg-accent"
                              : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                          )}
                        >
                          <span
                            data-accent-swatch={accent}
                            aria-hidden="true"
                            className="inline-block size-2.5 rounded-full ring-1 ring-foreground/15 ring-inset"
                          />
                          <span>{CHECKOUT_BRAND_ACCENT_LABELS[accent]}</span>
                        </Button>
                      );
                    })}
                  </div>

                  {/* Arbitrary Hex Brand Color Picker */}
                  <div className="flex items-center gap-2 pt-1">
                    <label
                      className="inline-flex shrink-0 cursor-pointer items-center gap-1.5 rounded-md border border-border bg-card px-2 py-1 text-xs"
                      aria-label="自定义品牌主色取色器"
                    >
                      <Input
                        type="color"
                        value={display.checkout_brand_color ?? "#1677ff"}
                        disabled={disabled}
                        onChange={(e) => {
                          const hex = normalizeCheckoutHexColor(e.target.value);
                          if (hex) patch({ checkout_brand_color: hex });
                        }}
                        className="checkout-color-input size-5 cursor-pointer border-0 bg-transparent p-0 shadow-none focus-visible:ring-0 md:h-5"
                      />
                      <span className="text-[11px] text-muted-foreground">自由取色</span>
                    </label>
                    <Input
                      value={brandHexInput}
                      disabled={disabled}
                      placeholder="#1677ff"
                      maxLength={7}
                      aria-label="自定义品牌主色十六进制色值"
                      className="h-8 flex-1 font-mono text-xs"
                      onChange={(e) => {
                        const next = e.target.value;
                        setBrandHexInput(next);
                        if (next.trim() === "") {
                          patch({ checkout_brand_color: null });
                        } else {
                          const normalized = normalizeCheckoutHexColor(next);
                          if (normalized) patch({ checkout_brand_color: normalized });
                        }
                      }}
                    />
                  </div>
                  {customBrandContrast && (
                    <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                      <ColorSwatchDot hex={customBrandContrast.light.primary} />
                      <span>
                        WCAG AA 对比度已自动校准 · 浅色 {customBrandContrast.light.primaryContrast}:1 / 深色{" "}
                        {customBrandContrast.dark.primaryContrast}:1
                      </span>
                    </p>
                  )}
                </section>

                <section className={sectionCls("surface")} data-inspector-section="surface">
                  <h3 className="text-xs font-semibold text-foreground">背景氛围与底色</h3>
                  <div className="grid grid-cols-5 gap-1">
                    {CHECKOUT_SURFACE_STYLES.map((style) => (
                      <Button
                        key={style}
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={disabled}
                        aria-pressed={display.checkout_surface_style === style}
                        onClick={() => patch({ checkout_surface_style: style })}
                        className={cn(
                          "h-auto w-full rounded-md border px-1.5 py-1.5 text-[11px] font-medium transition-colors",
                          display.checkout_surface_style === style
                            ? "border-foreground bg-accent text-foreground hover:bg-accent"
                            : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                        )}
                      >
                        {CHECKOUT_SURFACE_STYLE_LABELS[style].replace("底色", "").replace("主题", "")}
                      </Button>
                    ))}
                  </div>
                  <div className="grid grid-cols-2 gap-2 pt-1">
                    <div className="flex flex-col gap-1">
                      <span className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>自定义浅色底色</span>
                        {display.checkout_bg_color_light && !disabled && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => patch({ checkout_bg_color_light: null })}
                            className="h-auto px-1 py-0 text-[11px] font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
                          >
                            清除
                          </Button>
                        )}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="color"
                          aria-label="自定义浅色底色"
                          value={display.checkout_bg_color_light ?? "#f5f5f5"}
                          disabled={disabled}
                          onChange={(e) => {
                            const hex = normalizeCheckoutHexColor(e.target.value);
                            if (hex) patch({ checkout_bg_color_light: hex });
                          }}
                          className="checkout-color-input size-7 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5 md:h-7"
                        />
                        <Input
                          value={bgLightInput}
                          disabled={disabled}
                          placeholder="默认"
                          maxLength={7}
                          className="h-7 font-mono text-[11px]"
                          onChange={(e) => {
                            setBgLightInput(e.target.value);
                            if (!e.target.value.trim()) patch({ checkout_bg_color_light: null });
                            else {
                              const hex = normalizeCheckoutHexColor(e.target.value);
                              if (hex) patch({ checkout_bg_color_light: hex });
                            }
                          }}
                        />
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <span className="flex items-center justify-between text-[11px] text-muted-foreground">
                        <span>自定义深色底色</span>
                        {display.checkout_bg_color_dark && !disabled && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            onClick={() => patch({ checkout_bg_color_dark: null })}
                            className="h-auto px-1 py-0 text-[11px] font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
                          >
                            清除
                          </Button>
                        )}
                      </span>
                      <div className="flex items-center gap-1.5">
                        <Input
                          type="color"
                          aria-label="自定义深色底色"
                          value={display.checkout_bg_color_dark ?? "#0d1117"}
                          disabled={disabled}
                          onChange={(e) => {
                            const hex = normalizeCheckoutHexColor(e.target.value);
                            if (hex) patch({ checkout_bg_color_dark: hex });
                          }}
                          className="checkout-color-input size-7 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5 md:h-7"
                        />
                        <Input
                          value={bgDarkInput}
                          disabled={disabled}
                          placeholder="默认"
                          maxLength={7}
                          className="h-7 font-mono text-[11px]"
                          onChange={(e) => {
                            setBgDarkInput(e.target.value);
                            if (!e.target.value.trim()) patch({ checkout_bg_color_dark: null });
                            else {
                              const hex = normalizeCheckoutHexColor(e.target.value);
                              if (hex) patch({ checkout_bg_color_dark: hex });
                            }
                          }}
                        />
                      </div>
                    </div>
                  </div>
                </section>

                <section className={sectionCls("style_tokens")} data-inspector-section="style_tokens">
                  <h3 className="text-xs font-semibold text-foreground">质感、圆角、字体与按钮</h3>
                  <div className="flex flex-col gap-2.5">
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] text-muted-foreground">卡片质感</span>
                      <div className="grid grid-cols-4 gap-1">
                        {CHECKOUT_CARD_STYLES.map((c) => (
                          <Button
                            key={c}
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={disabled}
                            aria-pressed={display.checkout_card_style === c}
                            onClick={() => patch({ checkout_card_style: c })}
                            className={cn(
                              "h-auto w-full rounded-md border px-1.5 py-1 text-[11px] font-medium transition-colors",
                              display.checkout_card_style === c
                                ? "border-foreground bg-accent text-foreground hover:bg-accent"
                                : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                            )}
                          >
                            {CHECKOUT_CARD_STYLE_LABELS[c]}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <div className="grid grid-cols-2 gap-2.5">
                      <div className="flex flex-col gap-1">
                        <span className="text-[11px] text-muted-foreground">圆角尺度</span>
                        <div className="grid grid-cols-3 gap-1">
                          {CHECKOUT_CORNER_STYLES.map((c) => (
                            <Button
                              key={c}
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={disabled}
                              aria-pressed={display.checkout_corner_style === c}
                              onClick={() => patch({ checkout_corner_style: c })}
                              className={cn(
                                "h-auto w-full rounded-md border px-1 py-1 text-[11px] font-medium transition-colors",
                                display.checkout_corner_style === c
                                  ? "border-foreground bg-accent text-foreground hover:bg-accent"
                                  : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                              )}
                            >
                              {c === "sharp" ? "利落" : c === "rounded" ? "标准" : "柔和"}
                            </Button>
                          ))}
                        </div>
                      </div>
                      <div className="flex flex-col gap-1">
                        <span className="text-[11px] text-muted-foreground">字体风格</span>
                        <div className="grid grid-cols-3 gap-1">
                          {CHECKOUT_FONT_STYLES.map((f) => (
                            <Button
                              key={f}
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={disabled}
                              aria-pressed={display.checkout_font_style === f}
                              onClick={() => patch({ checkout_font_style: f })}
                              className={cn(
                                "h-auto w-full rounded-md border px-1 py-1 text-[11px] font-medium transition-colors",
                                display.checkout_font_style === f
                                  ? "border-foreground bg-accent text-foreground hover:bg-accent"
                                  : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                              )}
                            >
                              {f === "sans" ? "无衬线" : f === "serif" ? "衬线" : "等宽"}
                            </Button>
                          ))}
                        </div>
                      </div>
                    </div>
                    <div className="flex flex-col gap-1">
                      <span className="text-[11px] text-muted-foreground">主按钮风格</span>
                      <div className="grid grid-cols-4 gap-1">
                        {CHECKOUT_BUTTON_STYLES.map((b) => (
                          <Button
                            key={b}
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={disabled}
                            aria-pressed={display.checkout_button_style === b}
                            onClick={() => patch({ checkout_button_style: b })}
                            className={cn(
                              "h-auto w-full rounded-md border px-1.5 py-1 text-[11px] font-medium transition-colors",
                              display.checkout_button_style === b
                                ? "border-foreground bg-accent text-foreground hover:bg-accent"
                                : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                            )}
                          >
                            {CHECKOUT_BUTTON_STYLE_LABELS[b].replace("经典", "").replace("品牌", "").replace("轻透", "").replace("线性", "")}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center justify-between pt-0.5">
                      <FieldLabel htmlFor={`${idPrefix}-pill`} className="text-xs font-normal text-muted-foreground">
                        按钮全圆角胶囊造型
                      </FieldLabel>
                      <Switch
                        id={`${idPrefix}-pill`}
                        checked={display.checkout_button_pill}
                        disabled={disabled}
                        onCheckedChange={(c) => patch({ checkout_button_pill: Boolean(c) })}
                      />
                    </div>
                  </div>
                </section>
              </>
            )}

            {/* ═══════════════════ TAB 2: 版式素材 ═══════════════════ */}
            {tab === "layout" && (
              <>
                <section className={sectionCls("layout")} data-inspector-section="layout">
                  <h3 className="text-xs font-semibold text-foreground">桌面端页面版式</h3>
                  <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-2">
                    {CHECKOUT_DESKTOP_LAYOUTS.map((layout) => {
                      const active = display.checkout_desktop_layout === layout;
                      return (
                        <Button
                          key={layout}
                          type="button"
                          variant="ghost"
                          disabled={disabled}
                          aria-pressed={active}
                          onClick={() => patch({ checkout_desktop_layout: layout })}
                          className={cn(
                            "flex h-auto w-full flex-col items-stretch justify-start gap-1.5 rounded-lg border p-2 text-left font-normal whitespace-normal transition-colors",
                            active
                              ? "border-foreground bg-accent/60 text-foreground hover:bg-accent/70"
                              : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                          )}
                        >
                          <LayoutWireframe layout={layout} />
                          <span className="flex items-center justify-between text-xs font-medium text-foreground">
                            <span>{CHECKOUT_DESKTOP_LAYOUT_LABELS[layout]}</span>
                            {active && <CheckIcon className="size-3" aria-hidden="true" />}
                          </span>
                        </Button>
                      );
                    })}
                  </div>
                  {display.checkout_desktop_layout === "split" && (
                    <div className="flex items-center justify-between border-t border-border/60 pt-2.5">
                      <FieldLabel htmlFor={`${idPrefix}-split-reverse`} className="text-xs font-normal text-muted-foreground">
                        分屏左右互换（左付款码 · 右订单详情）
                      </FieldLabel>
                      <Switch
                        id={`${idPrefix}-split-reverse`}
                        checked={display.checkout_split_reverse}
                        disabled={disabled}
                        onCheckedChange={(c) => patch({ checkout_split_reverse: Boolean(c) })}
                      />
                    </div>
                  )}
                </section>

                <section className={sectionCls("logo")} data-inspector-section="logo">
                  <h3 className="text-xs font-semibold text-foreground">商户 Logo 与形态</h3>
                  <div className="flex items-center justify-between gap-2.5">
                    <div className="flex min-w-0 items-center gap-2.5">
                      <div className="flex size-11 shrink-0 items-center justify-center overflow-hidden rounded-lg border border-border bg-muted/40">
                        {logoBlobUrl ? (
                          <img
                            src={logoBlobUrl}
                            alt="商户 Logo"
                            className="block size-full object-contain"
                          />
                        ) : (
                          <ImageIcon className="size-4 text-muted-foreground" aria-hidden="true" />
                        )}
                      </div>
                      <div className="min-w-0">
                        <p className="text-xs font-medium text-foreground">
                          {display.checkout_logo_png_base64 ? "已配置自定义 Logo" : "使用系统默认图标"}
                        </p>
                        <p className="text-[11px] text-muted-foreground">
                          PNG / JPG / WebP，自动压缩 ≤ 24 KB
                        </p>
                      </div>
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                      <Input
                        ref={logoInputRef}
                        type="file"
                        accept="image/png,image/jpeg,image/webp"
                        className="sr-only"
                        disabled={disabled || logoBusy}
                        onChange={(e) => void handleLogoUpload(e.target.files?.[0])}
                      />
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        disabled={disabled || logoBusy}
                        onClick={() => logoInputRef.current?.click()}
                      >
                        <UploadIcon data-icon="inline-start" aria-hidden="true" />
                        <ButtonBusyContent pending={logoBusy}>
                          {display.checkout_logo_png_base64 ? "更换" : "上传"}
                        </ButtonBusyContent>
                      </Button>
                      {display.checkout_logo_png_base64 && !disabled && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="移除商户 Logo"
                          onClick={() => patch({ checkout_logo_png_base64: null })}
                        >
                          <Trash2Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                        </Button>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
                    <span className="text-xs text-muted-foreground">Logo 裁切形态</span>
                    <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
                      {CHECKOUT_LOGO_SHAPES.map((shape) => (
                        <Button
                          key={shape}
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={disabled}
                          aria-pressed={display.checkout_logo_shape === shape}
                          onClick={() => patch({ checkout_logo_shape: shape })}
                          className={cn(
                            "h-auto rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                            display.checkout_logo_shape === shape
                              ? "bg-background text-foreground shadow-xs hover:bg-background"
                              : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                          )}
                        >
                          {CHECKOUT_LOGO_SHAPE_LABELS[shape]}
                        </Button>
                      ))}
                    </div>
                  </div>
                </section>

                <section className={sectionCls("qr")} data-inspector-section="qr">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">付款二维码美化</h3>
                    {display.checkout_qr_center_badge !== "none" && (
                      <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                        ECC-H 30% 高容错
                      </Badge>
                    )}
                  </div>
                  <div className="flex flex-col gap-2.5">
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">码点样式</span>
                      <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
                        {CHECKOUT_QR_DOT_STYLES.map((dot) => (
                          <Button
                            key={dot}
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={disabled}
                            aria-pressed={display.checkout_qr_dot_style === dot}
                            onClick={() => patch({ checkout_qr_dot_style: dot })}
                            className={cn(
                              "h-auto rounded px-2.5 py-0.5 text-[11px] font-medium transition-colors",
                              display.checkout_qr_dot_style === dot
                                ? "bg-background text-foreground shadow-xs hover:bg-background"
                                : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                            )}
                          >
                            {CHECKOUT_QR_DOT_STYLE_LABELS[dot]}
                          </Button>
                        ))}
                      </div>
                    </div>
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">中心角标</span>
                      <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
                        {CHECKOUT_QR_CENTER_BADGES.map((badge) => (
                          <Button
                            key={badge}
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={disabled}
                            aria-pressed={display.checkout_qr_center_badge === badge}
                            onClick={() => patch({ checkout_qr_center_badge: badge })}
                            className={cn(
                              "h-auto rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                              display.checkout_qr_center_badge === badge
                                ? "bg-background text-foreground shadow-xs hover:bg-background"
                                : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                            )}
                          >
                            {CHECKOUT_QR_CENTER_BADGE_LABELS[badge]}
                          </Button>
                        ))}
                      </div>
                    </div>
                    {display.checkout_qr_center_badge === "logo" && !display.checkout_logo_png_base64 && (
                      <p className="text-[11px] text-warning-foreground">
                        尚未上传商户 Logo，请先在上方上传 Logo 后二维码中心才会显示。
                      </p>
                    )}
                    <div className="flex items-center justify-between gap-2">
                      <span className="text-xs text-muted-foreground">二维码外框</span>
                      <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
                        {CHECKOUT_QR_FRAME_STYLES.map((frame) => (
                          <Button
                            key={frame}
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={disabled}
                            aria-pressed={display.checkout_qr_frame_style === frame}
                            onClick={() => patch({ checkout_qr_frame_style: frame })}
                            className={cn(
                              "h-auto rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                              display.checkout_qr_frame_style === frame
                                ? "bg-background text-foreground shadow-xs hover:bg-background"
                                : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                            )}
                          >
                            {CHECKOUT_QR_FRAME_STYLE_LABELS[frame]}
                          </Button>
                        ))}
                      </div>
                    </div>
                  </div>
                </section>

                <section className={sectionCls("assets")} data-inspector-section="assets">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">视觉素材上传</h3>
                    <span className="text-[11px] text-muted-foreground">实时上传立即生效</span>
                  </div>
                  <div className="flex flex-col gap-2.5">
                    <CheckoutAssetUploader
                      ownerType={effectiveAssetOwner.ownerType}
                      ownerId={effectiveAssetOwner.ownerId}
                      kind="banner"
                      ownVersion={ownAssets.banner_version}
                      effectiveVersion={effectiveAssets.banner_version}
                      disabled={disabled}
                      onUploaded={refreshAssets}
                      onDeleted={refreshAssets}
                      bannerHeight={display.checkout_banner_height}
                      onBannerHeightChange={(h) => patch({ checkout_banner_height: h })}
                    />
                    <CheckoutAssetUploader
                      ownerType={effectiveAssetOwner.ownerType}
                      ownerId={effectiveAssetOwner.ownerId}
                      kind="background"
                      ownVersion={ownAssets.background_version}
                      effectiveVersion={effectiveAssets.background_version}
                      disabled={disabled}
                      onUploaded={refreshAssets}
                      onDeleted={refreshAssets}
                      bgBlur={display.checkout_bg_blur}
                      onBgBlurChange={(b) => patch({ checkout_bg_blur: b })}
                      bgOverlay={display.checkout_bg_overlay}
                      onBgOverlayChange={(o) => patch({ checkout_bg_overlay: o })}
                    />
                    <CheckoutAssetUploader
                      ownerType={effectiveAssetOwner.ownerType}
                      ownerId={effectiveAssetOwner.ownerId}
                      kind="support_qr"
                      ownVersion={ownAssets.support_qr_version}
                      effectiveVersion={effectiveAssets.support_qr_version}
                      disabled={disabled}
                      onUploaded={refreshAssets}
                      onDeleted={refreshAssets}
                      supportQrLabel={display.checkout_support_qr_label}
                      onSupportQrLabelChange={(label) =>
                        patch({ checkout_support_qr_label: label })
                      }
                    />
                  </div>
                </section>
              </>
            )}

            {/* ═══════════════════ TAB 3: 积木内容 ═══════════════════ */}
            {tab === "content" && (
              <>
                {/* Reorderable Block Order */}
                <Disclosure
                  variant="bordered"
                  label={
                    <span className="inline-flex items-center gap-1.5 text-xs font-semibold">
                      <ListOrderedIcon className="size-3.5" aria-hidden="true" />
                      <span>页面积木顺序编排</span>
                    </span>
                  }
                  hint="调整左右区上下顺序"
                >
                  <div className="flex flex-col gap-3">
                    <div className="flex flex-col gap-1.5">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        订单信息区顺序
                      </span>
                      {display.checkout_summary_blocks.map((block, index) => (
                        <div
                          key={block}
                          className="flex items-center justify-between rounded-md border border-border bg-card px-2.5 py-1.5 text-xs"
                        >
                          <span>{CHECKOUT_SUMMARY_BLOCK_LABELS[block]}</span>
                          <div className="flex items-center gap-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`上移${CHECKOUT_SUMMARY_BLOCK_LABELS[block]}`}
                              disabled={disabled || index === 0}
                              onClick={() =>
                                patch({
                                  checkout_summary_blocks: moveItem(
                                    display.checkout_summary_blocks,
                                    index,
                                    -1,
                                  ),
                                })
                              }
                            >
                              <ArrowUpIcon className="size-3" aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`下移${CHECKOUT_SUMMARY_BLOCK_LABELS[block]}`}
                              disabled={
                                disabled || index === display.checkout_summary_blocks.length - 1
                              }
                              onClick={() =>
                                patch({
                                  checkout_summary_blocks: moveItem(
                                    display.checkout_summary_blocks,
                                    index,
                                    1,
                                  ),
                                })
                              }
                            >
                              <ArrowDownIcon className="size-3" aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>

                    <div className="flex flex-col gap-1.5">
                      <span className="text-[11px] font-medium text-muted-foreground">
                        付款主区顺序
                      </span>
                      {display.checkout_payment_blocks.map((block, index) => (
                        <div
                          key={block}
                          className="flex items-center justify-between rounded-md border border-border bg-card px-2.5 py-1.5 text-xs"
                        >
                          <span>{CHECKOUT_PAYMENT_BLOCK_LABELS[block]}</span>
                          <div className="flex items-center gap-0.5">
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`上移${CHECKOUT_PAYMENT_BLOCK_LABELS[block]}`}
                              disabled={disabled || index === 0}
                              onClick={() =>
                                patch({
                                  checkout_payment_blocks: moveItem(
                                    display.checkout_payment_blocks,
                                    index,
                                    -1,
                                  ),
                                })
                              }
                            >
                              <ArrowUpIcon className="size-3" aria-hidden="true" />
                            </Button>
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`下移${CHECKOUT_PAYMENT_BLOCK_LABELS[block]}`}
                              disabled={
                                disabled || index === display.checkout_payment_blocks.length - 1
                              }
                              onClick={() =>
                                patch({
                                  checkout_payment_blocks: moveItem(
                                    display.checkout_payment_blocks,
                                    index,
                                    1,
                                  ),
                                })
                              }
                            >
                              <ArrowDownIcon className="size-3" aria-hidden="true" />
                            </Button>
                          </div>
                        </div>
                      ))}
                    </div>

                    <Button
                      type="button"
                      variant="outline"
                      size="xs"
                      disabled={disabled}
                      onClick={() =>
                        patch({
                          checkout_summary_blocks: [...DEFAULT_CHECKOUT_SUMMARY_BLOCKS],
                          checkout_payment_blocks: [...DEFAULT_CHECKOUT_PAYMENT_BLOCKS],
                        })
                      }
                    >
                      <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                      恢复默认区块顺序
                    </Button>
                  </div>
                </Disclosure>

                {/* Brand & Footer */}
                <section className={sectionCls("brand")} data-inspector-section="brand">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">品牌标识与页脚</h3>
                    <Switch
                      aria-label="显示收银台品牌栏"
                      checked={display.checkout_show_brand}
                      disabled={disabled}
                      onCheckedChange={(c) => patch({ checkout_show_brand: Boolean(c) })}
                    />
                  </div>
                  <div className="flex flex-col gap-2.5">
                    <Field>
                      <FieldLabel htmlFor={`${idPrefix}-name`} className="text-xs">
                        收银台品牌名
                      </FieldLabel>
                      <Input
                        id={`${idPrefix}-name`}
                        value={display.checkout_name}
                        disabled={disabled}
                        maxLength={40}
                        className="h-8 text-xs"
                        onChange={(e) => patch({ checkout_name: e.target.value })}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`${idPrefix}-subtitle`} className="text-xs">
                        品牌副标题（可选）
                      </FieldLabel>
                      <Input
                        id={`${idPrefix}-subtitle`}
                        value={display.checkout_subtitle ?? ""}
                        disabled={disabled}
                        maxLength={CHECKOUT_SUBTITLE_MAX_LENGTH}
                        placeholder="例如：官方安全收银 · 支付后秒级自动开通"
                        className="h-8 text-xs"
                        onChange={(e) => patch({ checkout_subtitle: e.target.value || null })}
                      />
                    </Field>
                    <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                      <Field>
                        <FieldLabel htmlFor={`${idPrefix}-help-url`} className="text-xs">
                          帮助 / 客服链接
                        </FieldLabel>
                        <Input
                          id={`${idPrefix}-help-url`}
                          value={display.checkout_help_url ?? ""}
                          disabled={disabled}
                          placeholder="https://..."
                          className="h-8 text-xs"
                          onChange={(e) => patch({ checkout_help_url: e.target.value || null })}
                        />
                      </Field>
                      <Field>
                        <FieldLabel htmlFor={`${idPrefix}-help-label`} className="text-xs">
                          链接文案
                        </FieldLabel>
                        <Input
                          id={`${idPrefix}-help-label`}
                          value={display.checkout_help_label ?? ""}
                          disabled={disabled}
                          maxLength={CHECKOUT_HELP_LABEL_MAX_LENGTH}
                          placeholder="商家帮助"
                          className="h-8 text-xs"
                          onChange={(e) => patch({ checkout_help_label: e.target.value || null })}
                        />
                      </Field>
                    </div>
                    <Field>
                      <FieldLabel htmlFor={`${idPrefix}-footer-text`} className="text-xs">
                        自定义页脚文字（可选）
                      </FieldLabel>
                      <Input
                        id={`${idPrefix}-footer-text`}
                        value={display.checkout_footer_text ?? ""}
                        disabled={disabled}
                        maxLength={CHECKOUT_FOOTER_TEXT_MAX_LENGTH}
                        placeholder="例如：工作日 09:00–22:00 在线售后支持"
                        className="h-8 text-xs"
                        onChange={(e) => patch({ checkout_footer_text: e.target.value || null })}
                      />
                    </Field>
                  </div>
                </section>

                {/* 4-Tone Notice Banner */}
                <section className={sectionCls("notice")} data-inspector-section="notice">
                  <h3 className="text-xs font-semibold text-foreground">公告提醒条</h3>
                  <div className="grid grid-cols-4 gap-1">
                    {CHECKOUT_NOTICE_TONES.map((tone) => (
                      <Button
                        key={tone}
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={disabled}
                        aria-pressed={display.checkout_notice_tone === tone}
                        onClick={() => patch({ checkout_notice_tone: tone })}
                        className={cn(
                          "h-auto w-full rounded-md border px-1.5 py-1 text-[11px] font-medium transition-colors",
                          display.checkout_notice_tone === tone
                            ? "border-foreground bg-accent text-foreground hover:bg-accent"
                            : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                        )}
                      >
                        {CHECKOUT_NOTICE_TONE_LABELS[tone]}
                      </Button>
                    ))}
                  </div>
                  <Textarea
                    rows={2}
                    value={display.checkout_notice ?? ""}
                    disabled={disabled}
                    maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                    placeholder="留空则不显示。例如：支付时请严格按页面金额付款，切勿修改小数尾数。"
                    className="text-xs"
                    onChange={(e) => patch({ checkout_notice: e.target.value || null })}
                  />
                </section>

                {/* Order & Amount toggles + inline copy */}
                <section className={sectionCls("order_meta")} data-inspector-section="order_meta">
                  <h3 className="text-xs font-semibold text-foreground">订单与金额展示</h3>
                  <div className="flex flex-col gap-2.5">
                    {(
                      [
                        ["checkout_show_product_name", "显示商品名称"],
                        ["checkout_show_merchant_order_no", "显示商家订单号"],
                        ["checkout_show_countdown", "显示支付倒计时"],
                        ["checkout_show_alipay_launch", "移动端显示「打开支付宝」按钮"],
                      ] as const
                    ).map(([key, label]) => (
                      <div key={key} className="flex items-center justify-between gap-2">
                        <FieldLabel htmlFor={`${idPrefix}-${key}`} className="text-xs font-normal">
                          {label}
                        </FieldLabel>
                        <Switch
                          id={`${idPrefix}-${key}`}
                          checked={display[key]}
                          disabled={disabled}
                          onCheckedChange={(c) => patch({ [key]: Boolean(c) })}
                        />
                      </div>
                    ))}
                    <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
                      <div className="flex items-center justify-between gap-2">
                        <FieldLabel htmlFor={`${idPrefix}-adj`} className="text-xs font-normal">
                          显示尾数微调明细与提醒
                        </FieldLabel>
                        <Switch
                          id={`${idPrefix}-adj`}
                          checked={display.checkout_show_amount_adjustment}
                          disabled={disabled}
                          onCheckedChange={(c) =>
                            patch({ checkout_show_amount_adjustment: Boolean(c) })
                          }
                        />
                      </div>
                      {display.checkout_show_amount_adjustment && (
                        <Input
                          aria-label="尾数微调说明"
                          value={display.checkout_adjustment_hint ?? ""}
                          disabled={disabled}
                          maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                          placeholder="留空默认「尾数微调 +{offset}」，支持 {amount} 与 {offset}"
                          className="h-8 text-xs"
                          onChange={(e) => patch({ checkout_adjustment_hint: e.target.value || null })}
                        />
                      )}
                    </div>
                  </div>
                </section>

                {/* Payment Area Custom Copy */}
                <section className={sectionCls("payment_copy")} data-inspector-section="payment_copy">
                  <h3 className="text-xs font-semibold text-foreground">付款区标题与按钮文案</h3>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor={`${idPrefix}-pay-head`} className="text-xs">
                        付款主标题
                      </FieldLabel>
                      <Input
                        id={`${idPrefix}-pay-head`}
                        value={display.checkout_pay_heading ?? ""}
                        disabled={disabled}
                        maxLength={CHECKOUT_PAY_HEADING_MAX_LENGTH}
                        placeholder="支付宝付款"
                        className="h-8 text-xs"
                        onChange={(e) => patch({ checkout_pay_heading: e.target.value || null })}
                      />
                    </Field>
                    <Field>
                      <FieldLabel htmlFor={`${idPrefix}-query-btn`} className="text-xs">
                        查询按钮文案
                      </FieldLabel>
                      <Input
                        id={`${idPrefix}-query-btn`}
                        value={display.checkout_query_button_label ?? ""}
                        disabled={disabled}
                        maxLength={CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH}
                        placeholder="我已付款，查询状态"
                        className="h-8 text-xs"
                        onChange={(e) =>
                          patch({ checkout_query_button_label: e.target.value || null })
                        }
                      />
                    </Field>
                  </div>
                  <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
                    <div className="flex items-center justify-between gap-2">
                      <FieldLabel htmlFor={`${idPrefix}-instr-sw`} className="text-xs font-normal">
                        显示扫码指引说明
                      </FieldLabel>
                      <Switch
                        id={`${idPrefix}-instr-sw`}
                        checked={display.checkout_show_payment_instructions}
                        disabled={disabled}
                        onCheckedChange={(c) =>
                          patch({ checkout_show_payment_instructions: Boolean(c) })
                        }
                      />
                    </div>
                    {display.checkout_show_payment_instructions && (
                      <Textarea
                        rows={2}
                        aria-label="扫码指引"
                        value={display.checkout_payment_instructions ?? ""}
                        disabled={disabled}
                        maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                        placeholder="留空使用默认指引，可使用 {amount} 插入应付金额"
                        className="text-xs"
                        onChange={(e) =>
                          patch({ checkout_payment_instructions: e.target.value || null })
                        }
                      />
                    )}
                  </div>
                </section>

                {/* Trust Badges (0-3) */}
                <section className={sectionCls("trust_badges")} data-inspector-section="trust_badges">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">
                      信任保障标签 ({display.checkout_trust_badges.length}/{CHECKOUT_TRUST_BADGES_MAX_COUNT})
                    </h3>
                    {display.checkout_trust_badges.length < CHECKOUT_TRUST_BADGES_MAX_COUNT && !disabled && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() =>
                          patch({
                            checkout_trust_badges: [
                              ...display.checkout_trust_badges,
                              "官方直连秒到账",
                            ],
                          })
                        }
                      >
                        <PlusIcon data-icon="inline-start" aria-hidden="true" />
                        添加标签
                      </Button>
                    )}
                  </div>
                  {display.checkout_trust_badges.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      展示在订单区提升买家支付信心，例如「自动发货」「7×24 售后」。
                    </p>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      {display.checkout_trust_badges.map((badge, idx) => (
                        <div key={idx} className="flex items-center gap-1.5">
                          <Input
                            value={badge}
                            disabled={disabled}
                            maxLength={CHECKOUT_TRUST_BADGE_MAX_LENGTH}
                            aria-label={`信任标签 ${idx + 1}`}
                            className="h-8 text-xs"
                            onChange={(e) => {
                              const next = [...display.checkout_trust_badges];
                              next[idx] = e.target.value;
                              patch({ checkout_trust_badges: next });
                            }}
                          />
                          {!disabled && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`删除信任标签 ${idx + 1}`}
                              onClick={() =>
                                patch({
                                  checkout_trust_badges: display.checkout_trust_badges.filter(
                                    (_, i) => i !== idx,
                                  ),
                                })
                              }
                            >
                              <XIcon className="size-3.5" aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Highlights (0-5) */}
                <section className={sectionCls("highlights")} data-inspector-section="highlights">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">
                      权益 / 购买须知 ({display.checkout_highlights.length}/{CHECKOUT_HIGHLIGHTS_MAX_COUNT})
                    </h3>
                    {display.checkout_highlights.length < CHECKOUT_HIGHLIGHTS_MAX_COUNT && !disabled && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() =>
                          patch({
                            checkout_highlights: [
                              ...display.checkout_highlights,
                              "付款确认后系统自动发放权益，无需人工审核",
                            ],
                          })
                        }
                      >
                        <PlusIcon data-icon="inline-start" aria-hidden="true" />
                        添加条目
                      </Button>
                    )}
                  </div>
                  {display.checkout_highlights.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      以清单形式展示商品包含的权益或重要购买须知。
                    </p>
                  ) : (
                    <div className="flex flex-col gap-1.5">
                      {display.checkout_highlights.map((item, idx) => (
                        <div key={idx} className="flex items-center gap-1.5">
                          <Input
                            value={item}
                            disabled={disabled}
                            maxLength={CHECKOUT_HIGHLIGHT_MAX_LENGTH}
                            aria-label={`权益条目 ${idx + 1}`}
                            className="h-8 text-xs"
                            onChange={(e) => {
                              const next = [...display.checkout_highlights];
                              next[idx] = e.target.value;
                              patch({ checkout_highlights: next });
                            }}
                          />
                          {!disabled && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="icon-xs"
                              aria-label={`删除权益条目 ${idx + 1}`}
                              onClick={() =>
                                patch({
                                  checkout_highlights: display.checkout_highlights.filter(
                                    (_, i) => i !== idx,
                                  ),
                                })
                              }
                            >
                              <XIcon className="size-3.5" aria-hidden="true" />
                            </Button>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Collapsible FAQ (0-4) */}
                <section className={sectionCls("faq")} data-inspector-section="faq">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">
                      折叠常见问题 FAQ ({display.checkout_faq.length}/{CHECKOUT_FAQ_MAX_COUNT})
                    </h3>
                    {display.checkout_faq.length < CHECKOUT_FAQ_MAX_COUNT && !disabled && (
                      <Button
                        type="button"
                        variant="outline"
                        size="xs"
                        onClick={() =>
                          patch({
                            checkout_faq: [
                              ...display.checkout_faq,
                              {
                                q: "为什么付款金额多了几分钱？",
                                a: "为确保系统在秒级内自动匹配您的订单，请严格按页面显示的实际金额支付。",
                              },
                            ],
                          })
                        }
                      >
                        <PlusIcon data-icon="inline-start" aria-hidden="true" />
                        添加问答
                      </Button>
                    )}
                  </div>
                  {display.checkout_faq.length === 0 ? (
                    <p className="text-[11px] text-muted-foreground">
                      以折叠手风琴形式解答买家高频疑问，减少客服压力。
                    </p>
                  ) : (
                    <div className="flex flex-col gap-2">
                      {display.checkout_faq.map((entry, idx) => (
                        <div
                          key={idx}
                          className="flex flex-col gap-1.5 rounded-md border border-border bg-card p-2.5"
                        >
                          <div className="flex items-center gap-1.5">
                            <Input
                              value={entry.q}
                              disabled={disabled}
                              maxLength={CHECKOUT_FAQ_QUESTION_MAX_LENGTH}
                              placeholder="问题标题"
                              aria-label={`问题 ${idx + 1}`}
                              className="h-7 text-xs font-medium"
                              onChange={(e) => {
                                const next = display.checkout_faq.map((row, i) =>
                                  i === idx ? { ...row, q: e.target.value } : row,
                                );
                                patch({ checkout_faq: next });
                              }}
                            />
                            {!disabled && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="icon-xs"
                                aria-label={`删除问答 ${idx + 1}`}
                                onClick={() =>
                                  patch({
                                    checkout_faq: display.checkout_faq.filter((_, i) => i !== idx),
                                  })
                                }
                              >
                                <Trash2Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
                              </Button>
                            )}
                          </div>
                          <Textarea
                            rows={2}
                            value={entry.a}
                            disabled={disabled}
                            maxLength={CHECKOUT_FAQ_ANSWER_MAX_LENGTH}
                            placeholder="回答内容"
                            aria-label={`回答 ${idx + 1}`}
                            className="text-xs"
                            onChange={(e) => {
                              const next = display.checkout_faq.map((row, i) =>
                                i === idx ? { ...row, a: e.target.value } : row,
                              );
                              patch({ checkout_faq: next });
                            }}
                          />
                        </div>
                      ))}
                    </div>
                  )}
                </section>

                {/* Confirmed Guide Card & Terminal States */}
                <section className={sectionCls("terminal")} data-inspector-section="terminal">
                  <div className="flex items-center justify-between">
                    <h3 className="text-xs font-semibold text-foreground">付款成功专属引导卡</h3>
                    <Switch
                      aria-label="启用付款成功引导卡"
                      checked={display.checkout_confirmed_guide !== null}
                      disabled={disabled}
                      onCheckedChange={(checked) =>
                        patch({
                          checkout_confirmed_guide: checked
                            ? {
                                title: "权益已就绪，请前往查收",
                                body: "如未自动跳转，请点击下方按钮返回您的个人中心或订单页。",
                                cta_label: "前往订单中心",
                                cta_url: null,
                              }
                            : null,
                        })
                      }
                    />
                  </div>
                  {display.checkout_confirmed_guide && (
                    <div className="flex flex-col gap-2">
                      <Input
                        value={display.checkout_confirmed_guide.title}
                        disabled={disabled}
                        maxLength={CHECKOUT_CONFIRMED_GUIDE_TITLE_MAX_LENGTH}
                        placeholder="引导标题（必填）"
                        className="h-8 text-xs"
                        onChange={(e) =>
                          patch({
                            checkout_confirmed_guide: {
                              ...display.checkout_confirmed_guide!,
                              title: e.target.value,
                            },
                          })
                        }
                      />
                      <Textarea
                        rows={2}
                        value={display.checkout_confirmed_guide.body ?? ""}
                        disabled={disabled}
                        maxLength={CHECKOUT_CONFIRMED_GUIDE_BODY_MAX_LENGTH}
                        placeholder="补充说明（可选）"
                        className="text-xs"
                        onChange={(e) =>
                          patch({
                            checkout_confirmed_guide: {
                              ...display.checkout_confirmed_guide!,
                              body: e.target.value || null,
                            },
                          })
                        }
                      />
                      <div className="grid grid-cols-2 gap-2">
                        <Input
                          value={display.checkout_confirmed_guide.cta_label ?? ""}
                          disabled={disabled}
                          maxLength={CHECKOUT_CONFIRMED_GUIDE_CTA_MAX_LENGTH}
                          placeholder="按钮文字（如：加入售后群）"
                          className="h-8 text-xs"
                          onChange={(e) =>
                            patch({
                              checkout_confirmed_guide: {
                                ...display.checkout_confirmed_guide!,
                                cta_label: e.target.value || null,
                              },
                            })
                          }
                        />
                        <Input
                          value={display.checkout_confirmed_guide.cta_url ?? ""}
                          disabled={disabled}
                          placeholder="https://...（仅限 HTTPS）"
                          className="h-8 text-xs"
                          onChange={(e) =>
                            patch({
                              checkout_confirmed_guide: {
                                ...display.checkout_confirmed_guide!,
                                cta_url: e.target.value || null,
                              },
                            })
                          }
                        />
                      </div>
                    </div>
                  )}

                  <Disclosure
                    variant="bordered"
                    label="各终态提示文案（已付 / 过期 / 核实 / 关闭）"
                  >
                    <div className="flex flex-col gap-2.5">
                      <Field>
                        <FieldLabel className="text-xs">付款成功说明</FieldLabel>
                        <Input
                          value={display.checkout_confirmed_detail ?? ""}
                          disabled={disabled}
                          maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                          placeholder="留空不显示额外说明"
                          className="h-8 text-xs"
                          onChange={(e) =>
                            patch({ checkout_confirmed_detail: e.target.value || null })
                          }
                        />
                      </Field>
                      {(
                        [
                          [
                            "checkout_show_expired_detail",
                            "checkout_expired_detail",
                            "已过期提示",
                          ],
                          [
                            "checkout_show_disputed_detail",
                            "checkout_disputed_detail",
                            "核实中提示",
                          ],
                          [
                            "checkout_show_closed_detail",
                            "checkout_closed_detail",
                            "已关闭提示",
                          ],
                        ] as const
                      ).map(([showKey, textKey, label]) => (
                        <div key={showKey} className="flex flex-col gap-1.5">
                          <div className="flex items-center justify-between">
                            <span className="text-xs text-muted-foreground">{label}</span>
                            <Switch
                              checked={display[showKey]}
                              disabled={disabled}
                              onCheckedChange={(c) => patch({ [showKey]: Boolean(c) })}
                            />
                          </div>
                          {display[showKey] && (
                            <Input
                              value={display[textKey] ?? ""}
                              disabled={disabled}
                              maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                              placeholder="留空使用系统默认说明"
                              className="h-8 text-xs"
                              onChange={(e) => patch({ [textKey]: e.target.value || null })}
                            />
                          )}
                        </div>
                      ))}
                    </div>
                  </Disclosure>
                </section>

                {/* Locale & Auto-Return */}
                <section className={sectionCls("locale_return")} data-inspector-section="locale_return">
                  <h3 className="text-xs font-semibold text-foreground">语言与自动回跳</h3>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <Field>
                      <FieldLabel htmlFor={`${idPrefix}-locale`} className="text-xs">
                        默认界面语言
                      </FieldLabel>
                      <Select
                        value={display.checkout_locale}
                        disabled={disabled}
                        items={CHECKOUT_LOCALES.map((code) => ({
                          value: code,
                          label: CHECKOUT_LOCALE_LABELS[code],
                        }))}
                        onValueChange={(v) => {
                          if (typeof v === "string") {
                            patch({ checkout_locale: v as CheckoutLocale });
                          }
                        }}
                      >
                        <SelectTrigger id={`${idPrefix}-locale`} className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {CHECKOUT_LOCALES.map((code) => (
                              <SelectItem key={code} value={code}>
                                {CHECKOUT_LOCALE_LABELS[code]}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </Field>
                    <div className="flex items-center justify-between self-end rounded-md border border-border bg-card px-2.5 py-1.5">
                      <FieldLabel htmlFor={`${idPrefix}-locale-toggle`} className="text-xs font-normal">
                        允许买家切换语言
                      </FieldLabel>
                      <Switch
                        id={`${idPrefix}-locale-toggle`}
                        checked={display.checkout_show_locale_toggle}
                        disabled={disabled}
                        onCheckedChange={(c) => patch({ checkout_show_locale_toggle: Boolean(c) })}
                      />
                    </div>
                  </div>
                  <div className="flex flex-col gap-1.5 border-t border-border/60 pt-2">
                    <span className="text-xs text-muted-foreground">付款成功后自动返回商家</span>
                    <div className="flex flex-wrap items-center gap-1.5">
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={disabled}
                        aria-pressed={display.checkout_auto_return_seconds === null}
                        onClick={() => patch({ checkout_auto_return_seconds: null })}
                        className={cn(
                          "h-auto rounded-md border px-2 py-1 text-xs font-medium",
                          display.checkout_auto_return_seconds === null
                            ? "border-foreground bg-accent text-foreground hover:bg-accent"
                            : "border-border bg-card text-muted-foreground hover:bg-muted/40",
                        )}
                      >
                        不自动跳
                      </Button>
                      {CHECKOUT_AUTO_RETURN_PRESETS.map((sec) => (
                        <Button
                          key={sec}
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={disabled}
                          aria-pressed={display.checkout_auto_return_seconds === sec}
                          onClick={() => patch({ checkout_auto_return_seconds: sec })}
                          className={cn(
                            "h-auto rounded-md border px-2 py-1 text-xs font-medium tabular-nums",
                            display.checkout_auto_return_seconds === sec
                              ? "border-foreground bg-accent text-foreground hover:bg-accent"
                              : "border-border bg-card text-muted-foreground hover:bg-muted/40",
                          )}
                        >
                          {sec} 秒
                        </Button>
                      ))}
                      <IntegerInput
                        min={CHECKOUT_AUTO_RETURN_MIN_SECONDS}
                        max={CHECKOUT_AUTO_RETURN_MAX_SECONDS}
                        value={display.checkout_auto_return_seconds ?? 5}
                        fallback={5}
                        disabled={disabled || display.checkout_auto_return_seconds === null}
                        aria-label="自定义自动返回秒数"
                        className="h-7 w-16 text-xs tabular-nums"
                        onCommit={(n) =>
                          patch({
                            checkout_auto_return_seconds: Math.max(
                              CHECKOUT_AUTO_RETURN_MIN_SECONDS,
                              Math.min(CHECKOUT_AUTO_RETURN_MAX_SECONDS, n),
                            ),
                          })
                        }
                      />
                    </div>
                  </div>
                </section>
              </>
            )}
          </div>
        </aside>

        {/* ─── Right Live 1:1 Preview Canvas Pane ─── */}
        <section className="checkout-preview-stage flex min-h-[560px] min-w-0 flex-col bg-muted/35 lg:min-h-0">
          {/* Preview toolbar */}
          <div className="flex shrink-0 flex-wrap items-center justify-between gap-2 border-b border-border bg-background/90 px-3 py-2">
            {/* Order state switcher */}
            <div className="inline-flex flex-wrap items-center rounded-lg border border-border bg-muted/40 p-0.5">
              {PREVIEW_STATES.map((item) => (
                <Button
                  key={item.value}
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-pressed={previewState === item.value}
                  onClick={() => setPreviewState(item.value)}
                  className={cn(
                    "h-auto rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                    previewState === item.value
                      ? "bg-background text-foreground shadow-xs hover:bg-background"
                      : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                  )}
                >
                  {item.label}
                </Button>
              ))}
            </div>

            {/* Device + Theme + Locale + Sample + Fullscreen */}
            <div className="flex flex-wrap items-center gap-1.5">
              {/* Viewport */}
              <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5">
                {(
                  [
                    ["desktop", "桌面", MonitorIcon],
                    ["tablet", "平板", TabletIcon],
                    ["mobile", "手机", SmartphoneIcon],
                  ] as const
                ).map(([mode, label, Icon]) => (
                  <Button
                    key={mode}
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-label={`${label}预览`}
                    aria-pressed={viewport === mode}
                    title={`${label}预览`}
                    onClick={() => setViewport(mode)}
                    className={cn(
                      "h-auto gap-1 rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                      viewport === mode
                        ? "bg-background text-foreground shadow-xs hover:bg-background"
                        : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    <span className="hidden xl:inline">{label}</span>
                  </Button>
                ))}
              </div>

              {/* Light / Dark */}
              <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="浅色预览"
                  aria-pressed={previewTheme === "light"}
                  title="浅色预览"
                  onClick={() => setPreviewTheme("light")}
                  className={cn(
                    "size-6 rounded-md transition-colors",
                    previewTheme === "light"
                      ? "bg-background text-foreground shadow-xs hover:bg-background"
                      : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                  )}
                >
                  <SunIcon className="size-3.5" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label="深色预览"
                  aria-pressed={previewTheme === "dark"}
                  title="深色预览"
                  onClick={() => setPreviewTheme("dark")}
                  className={cn(
                    "size-6 rounded-md transition-colors",
                    previewTheme === "dark"
                      ? "bg-background text-foreground shadow-xs hover:bg-background"
                      : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                  )}
                >
                  <MoonIcon className="size-3.5" aria-hidden="true" />
                </Button>
              </div>

              {/* Locale quick switcher */}
              <div className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5">
                {RESOLVED_CHECKOUT_LOCALES.map((code) => (
                  <Button
                    key={code}
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-pressed={previewLocale === code}
                    title={`预览语言：${RESOLVED_CHECKOUT_LOCALE_LABELS[code]}`}
                    onClick={() => setPreviewLocale(code)}
                    className={cn(
                      "h-auto rounded-md px-1.5 py-1 text-[10.5px] font-medium transition-colors",
                      previewLocale === code
                        ? "bg-background text-foreground shadow-xs hover:bg-background"
                        : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                    )}
                  >
                    {code === "zh-CN" ? "简" : code === "zh-TW" ? "繁" : "EN"}
                  </Button>
                ))}
              </div>

              {/* Sample order selector */}
              <Select
                value={sampleId}
                items={CHECKOUT_STUDIO_SAMPLE_ORDERS.map((s) => ({
                  value: s.id,
                  label: s.label,
                }))}
                onValueChange={(v) => {
                  if (typeof v === "string") setSampleId(v);
                }}
              >
                <SelectTrigger
                  aria-label="切换预览样例订单"
                  className="h-7 w-auto min-w-[7.5rem] text-[11px]"
                >
                  <SelectValue />
                </SelectTrigger>
                <SelectContent align="end">
                  <SelectGroup>
                    {CHECKOUT_STUDIO_SAMPLE_ORDERS.map((s) => (
                      <SelectItem key={s.id} value={s.id}>
                        {s.label}
                      </SelectItem>
                    ))}
                  </SelectGroup>
                </SelectContent>
              </Select>

              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setFullscreenOpen(true)}
              >
                <ExpandIcon data-icon="inline-start" aria-hidden="true" />
                全屏 1:1
              </Button>
            </div>
          </div>

          {/* Click-to-edit subtle status line */}
          <div className="flex shrink-0 items-center justify-between border-b border-border/50 bg-background/50 px-3 py-1 text-[11px] text-muted-foreground">
            <span className="inline-flex items-center gap-1.5">
              <MousePointerClickIcon className="size-3" aria-hidden="true" />
              <span>真实收银台 1:1 渲染 · 点击画布任意区块可快速定位编辑</span>
            </span>
            <span className="hidden font-mono sm:inline">
              {viewport === "mobile" ? "375px" : viewport === "tablet" ? "768px" : "1:1 桌面"}
            </span>
          </div>

          {/* Real 1:1 CheckoutApp iframe */}
          <div className="min-h-0 flex-1 overflow-hidden">
            <CheckoutPreviewFrame
              display={display}
              orderState={previewState}
              viewport={viewport}
              theme={previewTheme}
              locale={previewLocale}
              sample={sampleOrder}
              assetUrls={assetUrls}
              activeTarget={activeTarget}
              interactiveHotspots
              onSelectTarget={handleSelectTarget}
            />
          </div>
        </section>
      </div>

      {/* Fullscreen 1:1 Preview Dialog */}
      <Dialog open={fullscreenOpen} onOpenChange={setFullscreenOpen}>
        <DialogContent className="flex h-[92vh] w-[96vw] max-w-[1440px] flex-col gap-0 overflow-hidden p-0 sm:max-w-[1440px]">
          <DialogHeader className="flex shrink-0 flex-row items-center justify-between border-b border-border px-4 py-2.5 pr-12">
            <DialogTitle className="text-sm font-semibold">
              真实收银台 1:1 全屏预览（{PREVIEW_STATES.find((s) => s.value === previewState)?.label}）
            </DialogTitle>
            <div className="flex items-center gap-1.5">
              {PREVIEW_STATES.map((item) => (
                <Button
                  key={item.value}
                  type="button"
                  size="xs"
                  variant={previewState === item.value ? "default" : "outline"}
                  onClick={() => setPreviewState(item.value)}
                >
                  {item.label}
                </Button>
              ))}
              <Button
                type="button"
                size="icon-xs"
                variant="outline"
                aria-label="切换全屏预览明暗"
                onClick={() => setPreviewTheme((t) => (t === "dark" ? "light" : "dark"))}
              >
                {previewTheme === "dark" ? (
                  <SunIcon className="size-3.5" aria-hidden="true" />
                ) : (
                  <MoonIcon className="size-3.5" aria-hidden="true" />
                )}
              </Button>
            </div>
          </DialogHeader>
          <div className="min-h-0 flex-1">
            <CheckoutPreviewFrame
              display={display}
              orderState={previewState}
              viewport="desktop"
              theme={previewTheme}
              locale={previewLocale}
              sample={sampleOrder}
              assetUrls={assetUrls}
              interactiveHotspots={false}
              fullscreen
            />
          </div>
        </DialogContent>
      </Dialog>

      {/* Theme Library Dialog */}
      <CheckoutThemeLibraryDialog
        open={themeLibraryOpen}
        onOpenChange={setThemeLibraryOpen}
        currentDisplay={display}
        currentAssetOwner={effectiveAssetOwner}
        disabled={disabled}
        onApplyTheme={(next) => {
          onChange(next);
          refreshAssets();
        }}
        onUnboundTheme={(removedId) => {
          if (display.checkout_theme_id === removedId) {
            patch({ checkout_theme_id: null });
          }
          refreshAssets();
        }}
      />
    </>
  );
}
