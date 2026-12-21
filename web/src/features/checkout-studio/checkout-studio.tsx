import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
  AlertCircleIcon,
  ArrowLeftIcon,
  CheckCircle2Icon,
  CheckIcon,
  Code2Icon,
  ExpandIcon,
  ImageIcon,
  LayersIcon,
  LayoutGridIcon,
  MonitorIcon,
  MoonIcon,
  PaletteIcon,
  PanelLeftCloseIcon,
  PanelLeftOpenIcon,
  PlusIcon,
  Redo2Icon,
  RotateCcwIcon,
  SaveIcon,
  SmartphoneIcon,
  SparklesIcon,
  SunIcon,
  TabletIcon,
  Trash2Icon,
  TypeIcon,
  Undo2Icon,
  UnlinkIcon,
  UploadIcon,
  XIcon,
} from "lucide-react";
import { api, queryClient, result, type SitePolicy } from "@/api/client";
import { money } from "@/lib/format";
import { amountCandidates } from "../../../../src/shared/amount-allocation";
import { useSystemTheme } from "@/theme";
import { ConfirmDialog } from "@/components/confirm-dialog";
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
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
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
  CHECKOUT_CUSTOM_CSS_MAX_LENGTH,
  CHECKOUT_CUSTOM_CSS_SNIPPETS,
  sanitizeCheckoutCustomCss,
} from "../../../../src/shared/checkout-custom-css";
import {
  CHECKOUT_AMOUNT_EMPHASES,
  CHECKOUT_AMOUNT_EMPHASIS_LABELS,
  CHECKOUT_AUTO_RETURN_MAX_SECONDS,
  CHECKOUT_AUTO_RETURN_MIN_SECONDS,
  CHECKOUT_AUTO_RETURN_PRESETS,
  CHECKOUT_BANNER_ALIGN_LABELS,
  CHECKOUT_BANNER_ALIGNS,
  CHECKOUT_BRAND_ACCENT_LABELS,
  CHECKOUT_BRAND_ACCENTS,
  CHECKOUT_BUTTON_STYLE_LABELS,
  CHECKOUT_BUTTON_STYLES,
  CHECKOUT_CARD_STYLE_LABELS,
  CHECKOUT_CARD_STYLES,
  CHECKOUT_CARD_WIDTH_LABELS,
  CHECKOUT_CARD_WIDTHS,
  CHECKOUT_CONFIRMED_GUIDE_BODY_MAX_LENGTH,
  CHECKOUT_CONFIRMED_GUIDE_CTA_MAX_LENGTH,
  CHECKOUT_CONFIRMED_GUIDE_TITLE_MAX_LENGTH,
  CHECKOUT_CORNER_STYLES,
  CHECKOUT_DENSITIES,
  CHECKOUT_DENSITY_LABELS,
  CHECKOUT_DESKTOP_LAYOUT_DESCRIPTIONS,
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
  CHECKOUT_QR_SIZE_LABELS,
  CHECKOUT_QR_SIZES,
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
  type CheckoutPaymentBlock,
  type CheckoutSummaryBlock,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import {
  calibrateQrForegroundColor,
  deriveBrandColorPalette,
} from "../../../../src/shared/checkout-theme-color";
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
  type StudioZoomMode,
} from "./checkout-preview-frame";
import { CheckoutTemplateMenu } from "./checkout-template-menu";
import {
  CheckoutThemeLibraryDialog,
  checkoutThemesKey,
} from "./checkout-theme-library-dialog";
import { normalizeSiteDisplay } from "./normalize-display";
import { StudioBlockComposer } from "./studio-block-composer";
import { StudioCanvasDock } from "./studio-canvas-dock";
import { LayoutWireframe, PresetThumbnail } from "./studio-templates";

type StudioRailTab = "templates" | "layout" | "style" | "assets" | "content" | "code";

const RAIL_TABS: ReadonlyArray<{
  readonly id: StudioRailTab;
  readonly label: string;
  readonly icon: typeof SparklesIcon;
}> = [
  { id: "templates", label: "模板", icon: SparklesIcon },
  { id: "layout", label: "版式", icon: LayoutGridIcon },
  { id: "style", label: "风格", icon: PaletteIcon },
  { id: "assets", label: "素材", icon: ImageIcon },
  { id: "content", label: "内容", icon: TypeIcon },
  { id: "code", label: "高级", icon: Code2Icon },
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
  Record<CheckoutStudioTarget, { readonly tab: StudioRailTab; readonly section: string }>
> = {
  brand: { tab: "content", section: "brand" },
  banner: { tab: "assets", section: "assets" },
  notice: { tab: "content", section: "notice" },
  order_meta: { tab: "content", section: "order_meta" },
  breakdown: { tab: "content", section: "order_meta" },
  highlights: { tab: "content", section: "highlights" },
  trust_badges: { tab: "content", section: "trust_badges" },
  faq: { tab: "content", section: "faq" },
  pay_header: { tab: "content", section: "payment_copy" },
  amount: { tab: "style", section: "style_tokens" },
  qr: { tab: "style", section: "qr" },
  instructions: { tab: "content", section: "payment_copy" },
  actions: { tab: "content", section: "payment_copy" },
  confirmed_guide: { tab: "content", section: "terminal" },
  footer: { tab: "content", section: "brand" },
};

const DESIGNER_HEX_SWATCHES: ReadonlyArray<{ readonly hex: string; readonly label: string }> = [
  { hex: "#1677ff", label: "支付宝蓝" },
  { hex: "#2563eb", label: "皇家蓝" },
  { hex: "#0891b2", label: "青碧" },
  { hex: "#10b981", label: "翡翠绿" },
  { hex: "#4f46e5", label: "靛紫" },
  { hex: "#7c3aed", label: "星云紫" },
  { hex: "#e11d48", label: "玫红" },
  { hex: "#ea580c", label: "炽橙" },
  { hex: "#92400e", label: "暖棕" },
  { hex: "#18181b", label: "曜石黑" },
];

const MAX_HISTORY = 40;
const HISTORY_COALESCE_MS = 600;

const INLINE_DOCK_TARGETS = new Set<CheckoutStudioTarget>([
  "brand",
  "banner",
  "notice",
  "pay_header",
  "amount",
  "qr",
  "instructions",
  "actions",
  "footer",
]);

function isHexInputInvalid(raw: string): boolean {
  const trimmed = raw.trim();
  return trimmed.length > 0 && !normalizeCheckoutHexColor(trimmed);
}

function diffDisplayKeys(prev: SiteCheckoutDisplay, next: SiteCheckoutDisplay): string | null {
  const keys = Object.keys(next) as Array<keyof SiteCheckoutDisplay>;
  const changed: string[] = [];
  for (const key of keys) {
    if (prev[key] === next[key]) continue;
    if (JSON.stringify(prev[key]) !== JSON.stringify(next[key])) {
      changed.push(key);
    }
  }
  return changed.length > 0 ? changed.sort().join(",") : null;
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
  orderPolicy?: SitePolicy["orders"];
  assetOwner?: { readonly ownerType: CheckoutAssetOwnerType; readonly ownerId: string };
  value: Partial<SiteCheckoutDisplay> &
    Pick<
      SiteCheckoutDisplay,
      "checkout_name" | "checkout_help_url" | "checkout_show_product_name"
    >;
  disabled?: boolean;
  dirty?: boolean;
  saving?: boolean;
  title?: string;
  onBack?: () => void;
  onChange: (next: SiteCheckoutDisplay) => void;
  onValidationChange?: (hasInvalidDraft: boolean) => void;
  onSave?: () => void;
  onReset?: () => void;
}

export function CheckoutStudio({
  siteId,
  orderPolicy,
  assetOwner,
  value,
  disabled = false,
  dirty = false,
  saving = false,
  title,
  onBack,
  onChange,
  onValidationChange,
  onSave,
  onReset,
}: CheckoutStudioProps) {
  const idPrefix = useId();
  const display = useMemo(() => normalizeSiteDisplay(value), [value]);
  const logoInputRef = useRef<HTMLInputElement>(null);
  const inspectorScrollRef = useRef<HTMLDivElement>(null);
  const railButtonRefs = useRef<Partial<Record<StudioRailTab, HTMLButtonElement | null>>>({});
  const scrollTimerRef = useRef<number | null>(null);
  const highlightTimerRef = useRef<number | null>(null);
  const lastCommitRef = useRef<{ at: number; keys: string } | null>(null);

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
  const ownerKey = `${effectiveAssetOwner.ownerType}:${effectiveAssetOwner.ownerId}`;
  const lastOwnerKeyRef = useRef(ownerKey);

  const [tab, setTab] = useState<StudioRailTab>("templates");
  const [drawerOpen, setDrawerOpen] = useState(true);
  const [lastPreset, setLastPreset] = useState<string | null>(null);
  const [mobilePane, setMobilePane] = useState<"editor" | "preview">("editor");
  const [previewState, setPreviewState] = useState<CheckoutStudioPreviewState>("UNPAID");
  const [viewport, setViewport] = useState<StudioViewportMode>(() =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 1023px)").matches
      ? "mobile"
      : "desktop",
  );
  const [zoomMode, setZoomMode] = useState<StudioZoomMode>("fit");
  const [scalePercent, setScalePercent] = useState<number>(72);
  const systemTheme = useSystemTheme();
  const [previewOverride, setPreviewTheme] = useState<"light" | "dark" | null>(null);
  const previewTheme = previewOverride ??
    (display.checkout_theme_mode === "system" ? systemTheme : display.checkout_theme_mode);
  const [previewLocale, setPreviewLocale] = useState<ResolvedCheckoutLocale>(() =>
    display.checkout_locale === "zh-TW" || display.checkout_locale === "en"
      ? display.checkout_locale
      : "zh-CN",
  );
  const [sampleId, setSampleId] = useState<string>(CHECKOUT_STUDIO_SAMPLE_ORDERS[0]!.id);
  const [fullscreenOpen, setFullscreenOpen] = useState(false);
  const [fullscreenZoom, setFullscreenZoom] = useState<StudioZoomMode>("fit");
  const [discardOpen, setDiscardOpen] = useState(false);
  const [themeLibraryOpen, setThemeLibraryOpen] = useState(false);
  const [activeTarget, setActiveTarget] = useState<CheckoutStudioTarget | null>(null);
  const switchPreviewState = (next: CheckoutStudioPreviewState) => {
    if (next === previewState) return;
    setActiveTarget(null);
    setPreviewState(next);
  };
  const [dockAutoFocus, setDockAutoFocus] = useState(0);
  const [highlightedSection, setHighlightedSection] = useState<string | null>(null);
  const [logoBusy, setLogoBusy] = useState(false);

  // Undo / Redo local studio history
  const [past, setPast] = useState<SiteCheckoutDisplay[]>([]);
  const [future, setFuture] = useState<SiteCheckoutDisplay[]>([]);

  const [brandHexInput, setBrandHexInput] = useState<string>(display.checkout_brand_color ?? "");
  const [secondaryHexInput, setSecondaryHexInput] = useState<string>(
    display.checkout_brand_secondary_color ?? "",
  );
  const [qrFgInput, setQrFgInput] = useState<string>(display.checkout_qr_fg_color ?? "");
  const [bgLightInput, setBgLightInput] = useState<string>(display.checkout_bg_color_light ?? "");
  const [bgDarkInput, setBgDarkInput] = useState<string>(display.checkout_bg_color_dark ?? "");
  const [cssDraft, setCssDraft] = useState<string>(display.checkout_custom_css ?? "");

  const syncColorDrafts = useCallback((target: SiteCheckoutDisplay) => {
    setBrandHexInput(target.checkout_brand_color ?? "");
    setSecondaryHexInput(target.checkout_brand_secondary_color ?? "");
    setQrFgInput(target.checkout_qr_fg_color ?? "");
    setBgLightInput(target.checkout_bg_color_light ?? "");
    setBgDarkInput(target.checkout_bg_color_dark ?? "");
  }, []);

  const syncAllDrafts = useCallback((target: SiteCheckoutDisplay) => {
    syncColorDrafts(target);
    setCssDraft(target.checkout_custom_css ?? "");
  }, [syncColorDrafts]);

  // Reset history, selection, and local input drafts whenever switching site/owner.
  useEffect(() => {
    if (lastOwnerKeyRef.current === ownerKey) return;
    lastOwnerKeyRef.current = ownerKey;
    setLastPreset(null);
    setDiscardOpen(false);
    setPast([]);
    setFuture([]);
    setActiveTarget(null);
    lastCommitRef.current = null;
    syncAllDrafts(display);
  }, [ownerKey, display, syncAllDrafts]);

  // Sync hex & css inputs when draft changes externally
  useEffect(() => {
    setBrandHexInput(display.checkout_brand_color ?? "");
  }, [display.checkout_brand_color]);
  useEffect(() => {
    setSecondaryHexInput(display.checkout_brand_secondary_color ?? "");
  }, [display.checkout_brand_secondary_color]);
  useEffect(() => {
    setQrFgInput(display.checkout_qr_fg_color ?? "");
  }, [display.checkout_qr_fg_color]);
  useEffect(() => {
    setBgLightInput(display.checkout_bg_color_light ?? "");
  }, [display.checkout_bg_color_light]);
  useEffect(() => {
    setBgDarkInput(display.checkout_bg_color_dark ?? "");
  }, [display.checkout_bg_color_dark]);
  useEffect(() => {
    setCssDraft(display.checkout_custom_css ?? "");
  }, [display.checkout_custom_css]);

  // A manual preview is temporary and never changes the buyer's preference.
  useEffect(() => {
    setPreviewTheme(null);
  }, [ownerKey, display.checkout_theme_mode]);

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

  const brandHexInvalid = isHexInputInvalid(brandHexInput);
  const secondaryHexInvalid = isHexInputInvalid(secondaryHexInput);
  const qrFgInvalid = isHexInputInvalid(qrFgInput);
  const bgLightInvalid = isHexInputInvalid(bgLightInput);
  const bgDarkInvalid = isHexInputInvalid(bgDarkInput);
  const hasInvalidHexDraft =
    brandHexInvalid || secondaryHexInvalid || qrFgInvalid || bgLightInvalid || bgDarkInvalid;
  const cssValidation = useMemo(() => sanitizeCheckoutCustomCss(cssDraft), [cssDraft]);
  const hasInvalidDraft = !cssValidation.ok || hasInvalidHexDraft;

  useEffect(() => {
    onValidationChange?.(hasInvalidDraft);
  }, [hasInvalidDraft, onValidationChange]);

  useEffect(() => () => onValidationChange?.(false), [onValidationChange]);

  const commitChange = useCallback(
    (next: SiteCheckoutDisplay, options?: { readonly coalesce?: boolean }) => {
      const changedKeys = diffDisplayKeys(display, next);
      if (!changedKeys) return;
      const now = Date.now();
      const canCoalesce =
        options?.coalesce !== false &&
        lastCommitRef.current !== null &&
        lastCommitRef.current.keys === changedKeys &&
        now - lastCommitRef.current.at < HISTORY_COALESCE_MS;
      if (canCoalesce) {
        lastCommitRef.current = { at: now, keys: changedKeys };
      } else {
        setPast((prev) => [...prev.slice(-(MAX_HISTORY - 1)), display]);
        lastCommitRef.current =
          options?.coalesce === false ? null : { at: now, keys: changedKeys };
      }
      setFuture([]);
      onChange(next);
    },
    [display, onChange],
  );

  const patch = useCallback(
    (updates: Partial<SiteCheckoutDisplay>, options?: { readonly coalesce?: boolean }) => {
      commitChange({ ...display, ...updates }, options);
    },
    [commitChange, display],
  );

  const handleUndo = useCallback(() => {
    if (disabled || past.length === 0) return;
    const previous = past[past.length - 1]!;
    lastCommitRef.current = null;
    setPast((prev) => prev.slice(0, -1));
    setFuture((prev) => [display, ...prev.slice(0, MAX_HISTORY - 1)]);
    syncAllDrafts(previous);
    onChange(previous);
  }, [disabled, past, display, onChange, syncAllDrafts]);

  const handleRedo = useCallback(() => {
    if (disabled || future.length === 0) return;
    const next = future[0]!;
    lastCommitRef.current = null;
    setFuture((prev) => prev.slice(1));
    setPast((prev) => [...prev.slice(-(MAX_HISTORY - 1)), display]);
    syncAllDrafts(next);
    onChange(next);
  }, [disabled, future, display, onChange, syncAllDrafts]);

  const handlePreviewShortcut = useCallback(
    (shortcut: "undo" | "redo" | "save") => {
      if (disabled) return;
      if (shortcut === "undo") {
        handleUndo();
      } else if (shortcut === "redo") {
        handleRedo();
      } else if (shortcut === "save") {
        if (hasInvalidDraft) {
          toast.add({
            title: "请先修正 CSS 或颜色格式",
            type: "warning",
          });
          return;
        }
        if (onSave && dirty && !saving) {
          onSave();
        }
      }
    },
    [disabled, handleUndo, handleRedo, hasInvalidDraft, onSave, dirty, saving],
  );

  // Keyboard shortcuts: Ctrl/Cmd+Z undo, Ctrl/Cmd+Shift+Z or Ctrl+Y redo
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (disabled || event.altKey || event.isComposing) return;
      if (fullscreenOpen || themeLibraryOpen) return;
      const openModals = document.querySelectorAll(
        '[data-slot="dialog-content"], [data-slot="alert-dialog-content"], [data-slot="sheet-content"]',
      ).length;
      if (openModals > 0) return;

      const mod = event.ctrlKey || event.metaKey;
      if (!mod) return;
      const key = event.key.toLowerCase();

      const target = event.target as HTMLElement | null;
      if (
        target &&
        (target.tagName === "INPUT" ||
          target.tagName === "TEXTAREA" ||
          target.isContentEditable)
      ) {
        return;
      }
      if (key === "z") {
        if (event.shiftKey) {
          if (future.length > 0) {
            event.preventDefault();
            handleRedo();
          }
        } else if (past.length > 0) {
          event.preventDefault();
          handleUndo();
        }
      } else if (key === "y" && !event.shiftKey) {
        if (future.length > 0) {
          event.preventDefault();
          handleRedo();
        }
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [
    disabled,
    fullscreenOpen,
    themeLibraryOpen,
    past.length,
    future.length,
    handleUndo,
    handleRedo,
  ]);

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
  // A draft may be bound to a different theme than the published website.
  const effectiveAssets: CheckoutAssetVersions = {
    banner_version: ownAssets.banner_version ?? boundTheme?.assets.banner_version ?? null,
    background_version: ownAssets.background_version ?? boundTheme?.assets.background_version ?? null,
    support_qr_version: ownAssets.support_qr_version,
  };
  const assetUrls = useMemo(() => {
    const { ownerType, ownerId } = effectiveAssetOwner;
    const image = (kind: "banner" | "background", ownVersion: string | null) =>
      !ownVersion && boundTheme
        ? checkoutAssetAdminUrl("theme", boundTheme.theme_id, kind, boundTheme.assets[`${kind}_version`])
        : checkoutAssetAdminUrl(ownerType, ownerId, kind, ownVersion);
    return {
      banner: image("banner", ownAssets.banner_version),
      background: image("background", ownAssets.background_version),
      support_qr: checkoutAssetAdminUrl(ownerType, ownerId, "support_qr", ownAssets.support_qr_version),
    };
  }, [effectiveAssetOwner, ownAssets, boundTheme]);

  const logoBlobUrl = useCheckoutLogoBlobUrl(display.checkout_logo_png_base64);

  const sampleOrders = useMemo(() => {
    if (!orderPolicy) return CHECKOUT_STUDIO_SAMPLE_ORDERS;
    const standard = CHECKOUT_STUDIO_SAMPLE_ORDERS[0]!;
    const requested = standard.requestedAmountCents;
    const [payable = requested] = amountCandidates(requested, orderPolicy.amount_offset_mode ?? "INCREASE",
      orderPolicy.amount_offset_maximum_cents, Boolean(orderPolicy.allow_zero_amount_offset));
    return [{ ...standard, label: `按网站设置 (${money(payable)})`, payableAmountCents: payable },
      ...CHECKOUT_STUDIO_SAMPLE_ORDERS.slice(1)];
  }, [orderPolicy]);
  const sampleOrder = sampleOrders.find(item => item.id === sampleId) ?? sampleOrders[0]!;

  const customBrandContrast = useMemo(() => {
    if (!display.checkout_brand_color) return null;
    try {
      return deriveBrandColorPalette(display.checkout_brand_color);
    } catch {
      return null;
    }
  }, [display.checkout_brand_color]);

  const calibratedQrFg = useMemo(
    () =>
      display.checkout_qr_fg_color
        ? calibrateQrForegroundColor(display.checkout_qr_fg_color)
        : null,
    [display.checkout_qr_fg_color],
  );

  useEffect(
    () => () => {
      if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
      if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    },
    [],
  );

  const revealSection = useCallback((target: CheckoutStudioTarget) => {
    const route = TARGET_ROUTE_MAP[target];
    setTab(route.tab);
    setHighlightedSection(route.section);
    if (scrollTimerRef.current !== null) window.clearTimeout(scrollTimerRef.current);
    if (highlightTimerRef.current !== null) window.clearTimeout(highlightTimerRef.current);
    scrollTimerRef.current = window.setTimeout(() => {
      scrollTimerRef.current = null;
      const panel = inspectorScrollRef.current;
      const node = panel?.querySelector(`[data-inspector-section="${route.section}"]`);
      if (!panel || !node) return;
      const top = node.getBoundingClientRect().top - panel.getBoundingClientRect().top;
      panel.scrollBy?.({ top: top - 12, behavior: "instant" });
    }, 35);
    highlightTimerRef.current = window.setTimeout(() => {
      highlightTimerRef.current = null;
      setHighlightedSection((curr) => (curr === route.section ? null : curr));
    }, 1800);
  }, []);

  const jumpToTargetInspector = useCallback((target: CheckoutStudioTarget) => {
    setMobilePane("editor");
    setDrawerOpen(true);
    revealSection(target);
  }, [revealSection]);

  const handleSelectTarget = useCallback((target: CheckoutStudioTarget) => {
    setActiveTarget(target);
    revealSection(target);
  }, [revealSection]);

  const handleEditTarget = useCallback(
    (target: CheckoutStudioTarget) => {
      setActiveTarget(target);
      if (INLINE_DOCK_TARGETS.has(target)) {
        setDockAutoFocus((count) => count + 1);
      } else {
        jumpToTargetInspector(target);
      }
    },
    [jumpToTargetInspector],
  );

  const handleLogoUpload = async (file: File | undefined) => {
    if (!file) return;
    setLogoBusy(true);
    try {
      const base64 = await processCheckoutLogoFile(file);
      patch({ checkout_logo_png_base64: base64 }, { coalesce: false });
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
    const nextDefaults: SiteCheckoutDisplay = {
      ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
      checkout_name: display.checkout_name,
      checkout_help_url: display.checkout_help_url,
      checkout_show_product_name: true,
    };
    commitChange(nextDefaults, { coalesce: false });
    syncAllDrafts(nextDefaults);
    toast.add({ title: "已恢复默认外观，保留名称和帮助链接", type: "success" });
  };

  const refreshAssets = () => {
    void queryClient.invalidateQueries({ queryKey: ["checkout-assets"] });
  };

  const sectionCls = (name: string) =>
    cn(
      "flex flex-col gap-3 rounded-lg border border-border/75 bg-background/60 p-3 transition-shadow",
      highlightedSection === name && "ring-2 ring-primary/60",
    );

  const summaryBlockItems = useMemo(
    () =>
      display.checkout_summary_blocks.map((block: CheckoutSummaryBlock) => ({
        id: block,
        label: CHECKOUT_SUMMARY_BLOCK_LABELS[block],
        visible:
          block === "order_meta"
            ? display.checkout_show_product_name || display.checkout_show_merchant_order_no
            : undefined,
      })),
    [display.checkout_summary_blocks, display.checkout_show_product_name, display.checkout_show_merchant_order_no],
  );

  const paymentBlockItems = useMemo(
    () =>
      display.checkout_payment_blocks.map((block: CheckoutPaymentBlock) => ({
        id: block,
        label: CHECKOUT_PAYMENT_BLOCK_LABELS[block],
      })),
    [display.checkout_payment_blocks],
  );

  return (
    <>
      <div
        className="checkout-studio-workbench flex h-dvh min-h-0 min-w-0 flex-col overflow-hidden bg-card pb-[env(safe-area-inset-bottom)]"
        data-checkout-studio
      >
        <header className="@container/studio-header grid shrink-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-2 border-b bg-background px-2 pt-[calc(0.5rem+env(safe-area-inset-top))] pb-2 sm:px-3 xl:grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)]">
          <div className="contents lg:flex lg:min-w-0 lg:items-center lg:gap-2">
            <div className="flex min-w-0 flex-1 items-center gap-1.5 @max-[15rem]/studio-header:col-span-2">
              {onBack && (
                <Button type="button" variant="ghost" size="icon-sm" aria-label="返回" title="返回" onClick={onBack} disabled={saving}>
                  <ArrowLeftIcon aria-hidden="true" />
                </Button>
              )}
              <h1
                className="min-w-0 text-sm font-semibold wrap-anywhere @max-[15rem]/studio-header:line-clamp-2 @max-[15rem]/studio-header:leading-snug @min-[15rem]/studio-header:truncate"
                title={title}
              >
                {title ?? "收银台工坊"}
              </h1>
            </div>
            <div className={cn("order-3 flex min-w-0 flex-wrap items-center gap-1.5 @max-[15rem]/studio-header:col-span-2 lg:order-none", mobilePane !== "preview" && "max-lg:col-span-2")}>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                className="hidden size-7 lg:inline-flex"
                aria-label={drawerOpen ? "折叠左侧属性面板（专注画布）" : "展开左侧属性面板"}
                title={drawerOpen ? "折叠属性面板" : "展开属性面板"}
                onClick={() => setDrawerOpen((prev) => !prev)}
              >
                {drawerOpen ? (
                  <PanelLeftCloseIcon className="size-4" aria-hidden="true" />
                ) : (
                  <PanelLeftOpenIcon className="size-4" aria-hidden="true" />
                )}
              </Button>

              <div className="inline-flex items-center rounded-md border border-border bg-muted/40 p-0.5">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-6"
                  disabled={disabled || past.length === 0}
                  aria-label="撤销更改"
                  title="撤销 (Ctrl+Z)"
                  onClick={handleUndo}
                >
                  <Undo2Icon className="size-3.5" aria-hidden="true" />
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  className="size-6"
                  disabled={disabled || future.length === 0}
                  aria-label="重做更改"
                  title="重做 (Ctrl+Shift+Z)"
                  onClick={handleRedo}
                >
                  <Redo2Icon className="size-3.5" aria-hidden="true" />
                </Button>
              </div>

              {/* Mobile workspace switcher: Editor vs Live Preview */}
              <div
                role="group"
                aria-label="切换配置与预览"
                className="inline-flex items-center rounded-lg border border-border bg-muted/40 p-0.5 lg:hidden"
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-pressed={mobilePane === "editor"}
                  onClick={() => setMobilePane("editor")}
                  className={cn(
                    "h-6 rounded-md px-2 text-[11px] font-medium transition-colors",
                    mobilePane === "editor"
                      ? "bg-background text-foreground shadow-xs hover:bg-background"
                      : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                  )}
                >
                  配置
                </Button>
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  aria-pressed={mobilePane === "preview"}
                  onClick={() => setMobilePane("preview")}
                  className={cn(
                    "h-6 rounded-md px-2 text-[11px] font-medium transition-colors",
                    mobilePane === "preview"
                      ? "bg-background text-foreground shadow-xs hover:bg-background"
                      : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                  )}
                >
                  预览
                </Button>
              </div>

              {display.checkout_theme_id ? (
                <div className="hidden items-center gap-1 rounded-md border border-border bg-muted/35 px-2 py-1 text-[11px] 2xl:flex">
                  <LayersIcon className="size-3 text-muted-foreground" aria-hidden="true" />
                  <span className="max-w-[5rem] truncate font-medium text-foreground">
                    {boundTheme?.name ?? display.checkout_theme_id}
                  </span>
                  {!disabled && (
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-xs"
                      className="size-4"
                      aria-label="解除主题绑定"
                      title="解除主题绑定"
                      onClick={() => patch({ checkout_theme_id: null })}
                    >
                      <UnlinkIcon className="size-2.5 text-muted-foreground" aria-hidden="true" />
                    </Button>
                  )}
                </div>
              ) : null}

              {hasInvalidDraft && !disabled ? (
                <Badge variant="destructive" className="h-5 px-1.5 text-[10.5px]">
                  配置有误
                </Badge>
              ) : dirty && !disabled ? (
                <Badge variant="warning" className="hidden h-5 px-1.5 text-[10.5px] sm:inline-flex">
                  未保存
                </Badge>
              ) : null}
            </div>
          </div>

          {/* Center: Order States + Device + Theme + Locale + Zoom (hidden on mobile editor mode; shown in mobile preview mode and always on desktop) */}
          <div
            className={cn(
              "lg:order-4 lg:col-span-2 lg:flex lg:min-w-0 lg:flex-wrap lg:items-center lg:justify-center lg:gap-1.5 lg:border-t lg:pt-2 xl:order-2 xl:col-span-1 xl:border-t-0 xl:pt-0",
              mobilePane === "preview" ? "contents" : "hidden",
            )}
          >
            <div className="order-5 col-span-2 flex min-w-0 flex-wrap items-center gap-1.5 border-t pt-2 lg:contents">
              {/* Order state switcher */}
              <div className="admin-scroll-fade inline-flex max-w-full flex-nowrap items-center overflow-x-auto rounded-lg border border-border bg-muted/40 p-0.5">
                {PREVIEW_STATES.map((item) => (
                  <Button
                    key={item.value}
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-pressed={previewState === item.value}
                    onClick={() => switchPreviewState(item.value)}
                    className={cn(
                      "h-6 shrink-0 rounded-md px-2 text-[11px] font-medium transition-colors",
                      previewState === item.value
                        ? "bg-background text-foreground shadow-xs hover:bg-background"
                        : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                    )}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>

              {/* Viewport switcher */}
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
                      "h-6 gap-1 rounded-md px-1.5 text-[11px] font-medium transition-colors sm:px-2",
                      viewport === mode
                        ? "bg-background text-foreground shadow-xs hover:bg-background"
                        : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                    )}
                  >
                    <Icon className="size-3.5" aria-hidden="true" />
                    <span className="hidden 2xl:inline">{label}</span>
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

              {/* Locale switcher */}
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
                      "h-6 rounded-md px-1.5 text-[10.5px] font-medium transition-colors",
                      previewLocale === code
                        ? "bg-background text-foreground shadow-xs hover:bg-background"
                        : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                    )}
                  >
                    {code === "zh-CN" ? "简" : code === "zh-TW" ? "繁" : "EN"}
                  </Button>
                ))}
              </div>
            </div>

            {/* Zoom Fit vs 100% + Fullscreen */}
            <div className="inline-flex flex-wrap items-center gap-1 max-lg:order-4 max-lg:@min-[15rem]/studio-header:justify-self-end @max-[15rem]/studio-header:col-span-2 @max-[15rem]/studio-header:justify-self-start">
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="h-7 px-1.5 font-mono text-[10.5px] sm:px-2 sm:text-[11px]"
                aria-description="切换预览缩放模式"
                title={zoomMode === "fit" ? "按原尺寸预览" : "适应窗口"}
                onClick={() => setZoomMode((m) => (m === "fit" ? "100" : "fit"))}
              >
                {zoomMode === "fit" ? `适配 ${scalePercent}%` : "100%"}
              </Button>
              <Button
                type="button"
                variant="outline"
                size="xs"
                className="lg:size-7 lg:p-0"
                aria-label="全屏预览"
                title="全屏预览"
                onClick={() => {
                  setFullscreenZoom("fit");
                  setFullscreenOpen(true);
                }}
              >
                <ExpandIcon className="size-3.5" aria-hidden="true" />
                <span className="lg:hidden">全屏</span>
              </Button>
            </div>
          </div>

          {/* Right: Theme Library + Template Menu + Reset + Save */}
          <div className="order-2 flex flex-wrap items-center justify-end gap-1 @max-[15rem]/studio-header:col-span-2 sm:gap-1.5 xl:order-3">
            <Button
              type="button"
              variant="outline"
              size="xs"
              className="size-7 shrink-0 justify-center px-0 sm:w-auto sm:px-2"
              aria-label="主题库"
              title="主题库"
              onClick={() => setThemeLibraryOpen(true)}
            >
              <LayersIcon className="size-3.5 shrink-0" aria-hidden="true" />
              <span className="hidden sm:inline">主题库</span>
            </Button>
            <CheckoutTemplateMenu
              currentSiteId={siteId}
              currentDisplay={display}
              disabled={disabled}
              onApply={(next) => {
                commitChange(next, { coalesce: false });
                syncAllDrafts(next);
              }}
              onResetDefaults={handleResetDefaults}
              onDiscard={onReset && (dirty || hasInvalidDraft) && !saving ? () => setDiscardOpen(true) : undefined}
            />
            {onSave && (
              <Button
                type="button"
                size="xs"
                className="h-7 px-2.5"
                disabled={disabled || !dirty || saving || hasInvalidDraft}
                onClick={onSave}
              >
                <SaveIcon data-icon="inline-start" aria-hidden="true" />
                <ButtonBusyContent pending={saving}>保存</ButtonBusyContent>
              </Button>
            )}
          </div>
        </header>

        {/* ═══ MAIN WORKSPACE: LEFT ICON RAIL + COLLAPSIBLE DRAWER + FULL CANVAS STAGE ═══ */}
        <div className="flex min-h-0 flex-1 flex-col lg:flex-row">
          {/* Left Inspector Composite (Rail + Drawer) */}
          <aside
            className={cn(
              "min-h-0 shrink-0 flex-col border-b border-border bg-card lg:flex lg:flex-row lg:border-r lg:border-b-0",
              mobilePane === "editor" ? "flex flex-1 lg:flex-none" : "hidden",
              drawerOpen ? "lg:w-[372px]" : "lg:w-[60px]",
            )}
          >
            {/* Slim Vertical Tool Rail (6-column bar on mobile so all tabs stay visible without overflow) */}
            <div
              role="tablist"
              aria-label="设计器工具栏"
              className="grid shrink-0 grid-cols-6 gap-1 border-b border-border/70 bg-muted/25 p-1.5 lg:flex lg:w-[60px] lg:flex-col lg:justify-start lg:border-r lg:border-b-0 lg:px-1.5 lg:py-2"
            >
              {RAIL_TABS.map((item, idx) => {
                const Icon = item.icon;
                const active = tab === item.id && drawerOpen;
                const hasTabError =
                  (item.id === "code" && !cssValidation.ok) ||
                  (item.id === "style" && hasInvalidHexDraft);
                return (
                  <Button
                    key={item.id}
                    ref={(node) => {
                      railButtonRefs.current[item.id] = node;
                    }}
                    id={`${idPrefix}-rail-tab-${item.id}`}
                    type="button"
                    variant="ghost"
                    size="xs"
                    role="tab"
                    aria-selected={active}
                    aria-controls={`${idPrefix}-rail-panel`}
                    tabIndex={tab === item.id ? 0 : -1}
                    onClick={() => {
                      setTab(item.id);
                      setDrawerOpen(true);
                    }}
                    onKeyDown={(event) => {
                      let nextIndex = -1;
                      if (event.key === "ArrowDown" || event.key === "ArrowRight") {
                        nextIndex = (idx + 1) % RAIL_TABS.length;
                      } else if (event.key === "ArrowUp" || event.key === "ArrowLeft") {
                        nextIndex = (idx - 1 + RAIL_TABS.length) % RAIL_TABS.length;
                      } else if (event.key === "Home") {
                        nextIndex = 0;
                      } else if (event.key === "End") {
                        nextIndex = RAIL_TABS.length - 1;
                      }
                      if (nextIndex >= 0) {
                        event.preventDefault();
                        const nextTab = RAIL_TABS[nextIndex]!.id;
                        setTab(nextTab);
                        setDrawerOpen(true);
                        railButtonRefs.current[nextTab]?.focus();
                      }
                    }}
                    className={cn(
                      "relative flex h-auto min-w-0 w-full flex-col items-center justify-center gap-0.5 rounded-lg px-1 py-1.5 text-[10.5px] font-medium transition-colors lg:px-1.5 lg:py-2",
                      active
                        ? "bg-background text-foreground shadow-xs ring-1 ring-border hover:bg-background"
                        : "text-muted-foreground hover:bg-muted/60 hover:text-foreground",
                    )}
                  >
                    <Icon className="size-4" aria-hidden="true" />
                    <span>{item.label}</span>
                    {hasTabError && (
                      <>
                        <span
                          aria-hidden="true"
                          data-rail-error-dot={item.id}
                          className="pointer-events-none absolute top-1.5 right-1.5 size-1.5 rounded-full bg-destructive"
                        />
                        <span className="sr-only">（当前分类存在格式错误）</span>
                      </>
                    )}
                  </Button>
                );
              })}
            </div>

            {/* Focused Property Drawer */}
            {drawerOpen && (
              <div
                ref={inspectorScrollRef}
                id={`${idPrefix}-rail-panel`}
                role="tabpanel"
                aria-labelledby={`${idPrefix}-rail-tab-${tab}`}
                className="flex min-h-0 flex-1 flex-col gap-3 overflow-y-auto p-3"
              >
                {/* ═══════════════════ RAIL 1: 模板库与成品皮肤 ═══════════════════ */}
                {tab === "templates" && (
                  <>
                    <div className="flex flex-col gap-1.5" role="group" aria-label="收银台模板">
                      <div className="flex items-center justify-between px-0.5 pb-0.5">
                        <span className="text-[11px] font-medium text-muted-foreground">精选预设</span>
                        <span className="font-mono text-[10.5px] text-muted-foreground">
                          {CHECKOUT_STYLE_PRESETS.length} 套
                        </span>
                      </div>
                      {CHECKOUT_STYLE_PRESETS.map((preset) => {
                        const modified = Object.entries(preset.patch).filter(
                          ([key, value]) => display[key as keyof SiteCheckoutDisplay] !== value,
                        ).length;
                        const active = modified === 0;
                        const adjusted = !active && lastPreset === preset.id &&
                          preset.patch.checkout_desktop_layout === display.checkout_desktop_layout;
                        return (
                          <Button
                            key={preset.id}
                            type="button"
                            variant="ghost"
                            disabled={disabled}
                            data-studio-preset={preset.id}
                            aria-pressed={active}
                            onClick={() => {
                              const next = { ...display, ...preset.patch };
                              commitChange(next, { coalesce: false });
                              setLastPreset(preset.id);
                              syncColorDrafts(next);
                              setPreviewTheme(null);
                              setActiveTarget(null);
                            }}
                            className={cn(
                              "group h-auto w-full min-w-0 items-center justify-start gap-2.5 rounded-xl border bg-background/50 p-1.5 pr-2.5 text-left transition-all",
                              active
                                ? "border-foreground/85 bg-accent/45 shadow-xs ring-1 ring-foreground/20 hover:bg-accent/55"
                                : "border-border/75 hover:border-foreground/35 hover:bg-muted/35",
                            )}
                          >
                            <span className="relative block h-[58px] w-[96px] shrink-0 overflow-hidden rounded-[7px] ring-1 ring-inset ring-black/10 dark:ring-white/12">
                              <span className="block size-full transition-transform duration-200 ease-out group-hover:scale-[1.03]">
                                <PresetThumbnail preset={preset} />
                              </span>
                            </span>
                            <span className="flex min-w-0 flex-1 flex-col justify-center gap-0.5">
                              <span className="flex min-w-0 items-center justify-between gap-1.5">
                                <span className="truncate text-[13px] font-semibold tracking-tight text-foreground">
                                  {preset.name}
                                </span>
                                {active ? (
                                  <span className="inline-flex size-4 shrink-0 items-center justify-center rounded-full bg-foreground text-background">
                                    <CheckIcon className="size-2.5 stroke-[2.5]" aria-label="已选用" />
                                  </span>
                                ) : adjusted ? (
                                  <span className="shrink-0 rounded-full bg-muted px-1.5 py-0.5 text-[10px] font-medium text-muted-foreground">
                                    已改 {modified} 项
                                  </span>
                                ) : null}
                              </span>
                              <span className="truncate text-[11px] font-normal text-muted-foreground">
                                {preset.subtitle}
                              </span>
                            </span>
                          </Button>
                        );
                      })}
                    </div>

                    <section className={cn("@container/theme-mode", sectionCls("theme_mode"))} data-inspector-section="theme_mode">
                      <h3 className="text-xs font-semibold text-foreground">默认明暗模式</h3>
                      <div className="flex flex-wrap gap-1.5 @min-[15rem]/theme-mode:grid @min-[15rem]/theme-mode:grid-cols-[1.3fr_1fr_1fr]">
                        {CHECKOUT_THEME_MODES.map((mode) => (
                          <Button
                            key={mode}
                            type="button"
                            variant="ghost"
                            size="xs"
                            disabled={disabled}
                            aria-pressed={display.checkout_theme_mode === mode}
                            onClick={() => {
                              patch({ checkout_theme_mode: mode });
                              setPreviewTheme(null);
                            }}
                            className={cn(
                              "h-auto min-w-0 max-w-full flex-auto rounded-md border px-2 py-1.5 text-xs font-medium whitespace-normal transition-colors",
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
                        <FieldLabel
                          htmlFor={`${idPrefix}-show-theme-toggle`}
                          className="text-xs font-normal text-muted-foreground"
                        >
                          允许买家切换明暗模式
                        </FieldLabel>
                        <Switch
                          id={`${idPrefix}-show-theme-toggle`}
                          checked={display.checkout_show_theme_toggle}
                          disabled={disabled}
                          onCheckedChange={(c) => patch({ checkout_show_theme_toggle: Boolean(c) })}
                        />
                      </div>
                    </section>
                  </>
                )}

                {/* ═══════════════════ RAIL 2: 版式与积木编排 ═══════════════════ */}
                {tab === "layout" && (
                  <>
                    <section className={sectionCls("layout")} data-inspector-section="layout">
                      <h3 className="text-xs font-semibold text-foreground">页面版式</h3>
                      <div className="grid grid-cols-2 gap-2">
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
                              <div className="flex flex-col gap-0.5">
                                <span className="flex items-center justify-between text-xs font-semibold text-foreground">
                                  <span>{CHECKOUT_DESKTOP_LAYOUT_LABELS[layout]}</span>
                                  {active && <CheckIcon className="size-3" aria-hidden="true" />}
                                </span>
                                <span className="text-[11px] leading-snug text-muted-foreground">
                                  {CHECKOUT_DESKTOP_LAYOUT_DESCRIPTIONS[layout]}
                                </span>
                              </div>
                            </Button>
                          );
                        })}
                      </div>

                      {(display.checkout_desktop_layout === "split" ||
                        display.checkout_desktop_layout === "showcase") && (
                        <div className="flex items-center justify-between border-t border-border/60 pt-2.5">
                          <FieldLabel
                            htmlFor={`${idPrefix}-split-reverse`}
                            className="text-xs font-normal text-muted-foreground"
                          >
                            付款区在左，订单在右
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

                    <section className={sectionCls("spacing")} data-inspector-section="spacing">
                      <h3 className="text-xs font-semibold text-foreground">宽度与间距</h3>
                      <div className="grid grid-cols-2 gap-2.5">
                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] text-muted-foreground">页面宽度</span>
                          <div className="grid grid-cols-3 gap-1">
                            {CHECKOUT_CARD_WIDTHS.map((w) => (
                              <Button
                                key={w}
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={disabled}
                                aria-pressed={display.checkout_card_width === w}
                                onClick={() => patch({ checkout_card_width: w })}
                                className={cn(
                                  "h-auto w-full rounded-md border px-1 py-1 text-[11px] font-medium",
                                  display.checkout_card_width === w
                                    ? "border-foreground bg-accent text-foreground"
                                    : "border-border bg-card text-muted-foreground hover:bg-muted/40",
                                )}
                              >
                                {CHECKOUT_CARD_WIDTH_LABELS[w]}
                              </Button>
                            ))}
                          </div>
                        </div>
                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] text-muted-foreground">内容密度</span>
                          <div className="grid grid-cols-3 gap-1">
                            {CHECKOUT_DENSITIES.map((d) => (
                              <Button
                                key={d}
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={disabled}
                                aria-pressed={display.checkout_density === d}
                                onClick={() => patch({ checkout_density: d })}
                                className={cn(
                                  "h-auto w-full rounded-md border px-1 py-1 text-[11px] font-medium",
                                  display.checkout_density === d
                                    ? "border-foreground bg-accent text-foreground"
                                    : "border-border bg-card text-muted-foreground hover:bg-muted/40",
                                )}
                              >
                                {CHECKOUT_DENSITY_LABELS[d]}
                              </Button>
                            ))}
                          </div>
                        </div>
                      </div>
                    </section>

                    <section className={sectionCls("blocks")} data-inspector-section="blocks">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold text-foreground">区块顺序</h3>
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          disabled={disabled}
                          className="h-auto px-1.5 py-0.5 text-[11px] text-muted-foreground"
                          onClick={() =>
                            patch({
                              checkout_summary_blocks: [...DEFAULT_CHECKOUT_SUMMARY_BLOCKS],
                              checkout_payment_blocks: [...DEFAULT_CHECKOUT_PAYMENT_BLOCKS],
                            })
                          }
                        >
                          <RotateCcwIcon data-icon="inline-start" aria-hidden="true" />
                          复位
                        </Button>
                      </div>
                      <StudioBlockComposer
                        title="订单区"
                        items={summaryBlockItems}
                        disabled={disabled}
                        onReorder={(next) => patch({ checkout_summary_blocks: next })}
                      />
                      <StudioBlockComposer
                        title="付款区"
                        items={paymentBlockItems}
                        disabled={disabled}
                        onReorder={(next) => patch({ checkout_payment_blocks: next })}
                      />
                    </section>
                  </>
                )}

                {/* ═══════════════════ RAIL 3: 色彩、质感与二维码 ═══════════════════ */}
                {tab === "style" && (
                  <>
                    <section className={sectionCls("colors")} data-inspector-section="colors">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold text-foreground">品牌主色与渐变副色</h3>
                        {(display.checkout_brand_color || display.checkout_brand_secondary_color) &&
                          !disabled && (
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              onClick={() =>
                                patch({
                                  checkout_brand_color: null,
                                  checkout_brand_secondary_color: null,
                                  checkout_brand_accent: "default",
                                })
                              }
                              className="h-auto px-1 py-0 text-[11px] font-normal text-muted-foreground hover:bg-transparent hover:text-foreground"
                            >
                              恢复默认
                            </Button>
                          )}
                      </div>

                      {/* Designer Circular Color Swatch Matrix */}
                      <div className="grid grid-cols-5 gap-1.5">
                        {DESIGNER_HEX_SWATCHES.map((swatch) => {
                          const active = display.checkout_brand_color === swatch.hex;
                          return (
                            <Button
                              key={swatch.hex}
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={disabled}
                              aria-label={`选择品牌色 ${swatch.label}`}
                              aria-pressed={active}
                              title={`${swatch.label} (${swatch.hex})`}
                              onClick={() =>
                                patch(
                                  {
                                    checkout_brand_color: swatch.hex,
                                    checkout_brand_secondary_color: null,
                                    checkout_brand_accent: "default",
                                  },
                                  { coalesce: false },
                                )
                              }
                              className={cn(
                                "h-8 w-full justify-center rounded-lg border p-1 transition-all",
                                active
                                  ? "border-foreground bg-accent ring-1 ring-foreground/25"
                                  : "border-border/70 bg-card hover:border-foreground/35",
                              )}
                            >
                              <ColorSwatchDot hex={swatch.hex} />
                            </Button>
                          );
                        })}
                      </div>

                      {/* Primary + Secondary Gradient Hex Pickers */}
                      <div className="grid grid-cols-2 gap-2 pt-0.5">
                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] text-muted-foreground">主色 HEX</span>
                          <div className="flex items-center gap-1.5">
                            <Input
                              type="color"
                              aria-label="自定义品牌主色取色器"
                              value={display.checkout_brand_color ?? "#1677ff"}
                              disabled={disabled}
                              onChange={(e) => {
                                const hex = normalizeCheckoutHexColor(e.target.value);
                                if (hex) patch({ checkout_brand_color: hex });
                              }}
                              className="checkout-color-input size-7 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5 md:h-7"
                            />
                            <Input
                              value={brandHexInput}
                              disabled={disabled}
                              placeholder="#1677ff"
                              maxLength={7}
                              aria-label="自定义品牌主色十六进制色值"
                              aria-invalid={brandHexInvalid || undefined}
                              className={cn(
                                "h-7 font-mono text-[11px]",
                                brandHexInvalid &&
                                  "border-destructive focus-visible:ring-destructive/30",
                              )}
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
                              onBlur={() => {
                                if (brandHexInvalid) {
                                  setBrandHexInput(display.checkout_brand_color ?? "");
                                } else {
                                  const normalized = normalizeCheckoutHexColor(brandHexInput);
                                  setBrandHexInput(normalized ?? "");
                                }
                              }}
                            />
                          </div>
                        </div>
                        <div className="flex flex-col gap-1">
                          <span className="flex items-center justify-between text-[11px] text-muted-foreground">
                            <span>渐变副色</span>
                            {display.checkout_brand_secondary_color && !disabled && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => patch({ checkout_brand_secondary_color: null })}
                                className="h-auto px-1 py-0 text-[10px] font-normal text-muted-foreground"
                              >
                                自动
                              </Button>
                            )}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Input
                              type="color"
                              aria-label="自定义渐变副色"
                              value={display.checkout_brand_secondary_color ?? "#0284c7"}
                              disabled={disabled}
                              onChange={(e) => {
                                const hex = normalizeCheckoutHexColor(e.target.value);
                                if (hex) patch({ checkout_brand_secondary_color: hex });
                              }}
                              className="checkout-color-input size-7 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5 md:h-7"
                            />
                            <Input
                              value={secondaryHexInput}
                              disabled={disabled}
                              placeholder="自动"
                              maxLength={7}
                              aria-label="自定义渐变副色十六进制色值"
                              aria-invalid={secondaryHexInvalid || undefined}
                              className={cn(
                                "h-7 font-mono text-[11px]",
                                secondaryHexInvalid &&
                                  "border-destructive focus-visible:ring-destructive/30",
                              )}
                              onChange={(e) => {
                                const next = e.target.value;
                                setSecondaryHexInput(next);
                                if (next.trim() === "") {
                                  patch({ checkout_brand_secondary_color: null });
                                } else {
                                  const normalized = normalizeCheckoutHexColor(next);
                                  if (normalized) patch({ checkout_brand_secondary_color: normalized });
                                }
                              }}
                              onBlur={() => {
                                if (secondaryHexInvalid) {
                                  setSecondaryHexInput(
                                    display.checkout_brand_secondary_color ?? "",
                                  );
                                } else {
                                  const normalized = normalizeCheckoutHexColor(secondaryHexInput);
                                  setSecondaryHexInput(normalized ?? "");
                                }
                              }}
                            />
                          </div>
                        </div>
                      </div>

                      {(brandHexInvalid || secondaryHexInvalid) && (
                        <p className="text-[11px] text-destructive">
                          请按 #1677ff 格式填写，离开输入框后会还原无效值。
                        </p>
                      )}

                      {customBrandContrast && (
                        <p className="flex items-center gap-1.5 text-[11px] text-muted-foreground">
                          <ColorSwatchDot hex={customBrandContrast.light.primary} />
                          <span>
                            对比度 · 浅 {customBrandContrast.light.primaryContrast}:1 / 深{" "}
                            {customBrandContrast.dark.primaryContrast}:1
                          </span>
                        </p>
                      )}

                      {/* Compact fallback curated accents disclosure */}
                      <Disclosure label="预设色板">
                        <div className="flex flex-wrap gap-1.5">
                          {CHECKOUT_BRAND_ACCENTS.map((accent) => {
                            const active =
                              !display.checkout_brand_color &&
                              display.checkout_brand_accent === accent;
                            return (
                              <Button
                                key={accent}
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={disabled}
                                aria-pressed={active}
                                onClick={() =>
                                  patch(
                                    {
                                      checkout_brand_accent: accent,
                                      checkout_brand_color: null,
                                      checkout_brand_secondary_color: null,
                                    },
                                    { coalesce: false },
                                  )
                                }
                                className={cn(
                                  "h-auto gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium",
                                  active
                                    ? "border-foreground bg-accent text-foreground"
                                    : "border-border bg-card text-muted-foreground",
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
                      </Disclosure>
                    </section>

                    <section className={sectionCls("surface")} data-inspector-section="surface">
                      <h3 className="text-xs font-semibold text-foreground">页面背景</h3>
                      <div className="grid grid-cols-3 gap-1.5">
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
                              "h-auto w-full rounded-md border px-2 py-1.5 text-[11px] font-medium transition-colors",
                              display.checkout_surface_style === style
                                ? "border-foreground bg-accent text-foreground hover:bg-accent"
                                : "border-border bg-card text-muted-foreground hover:bg-muted/40 hover:text-foreground",
                            )}
                          >
                            {CHECKOUT_SURFACE_STYLE_LABELS[style]}
                          </Button>
                        ))}
                      </div>
                      <div className="grid grid-cols-2 gap-2 pt-1">
                        <div className="flex flex-col gap-1">
                          <span className="flex items-center justify-between text-[11px] text-muted-foreground">
                            <span>浅色底色</span>
                            {display.checkout_bg_color_light && !disabled && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => patch({ checkout_bg_color_light: null })}
                                className="h-auto px-1 py-0 text-[10px] font-normal text-muted-foreground"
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
                              aria-label="自定义浅色底色十六进制色值"
                              aria-invalid={bgLightInvalid || undefined}
                              className={cn(
                                "h-7 font-mono text-[11px]",
                                bgLightInvalid &&
                                  "border-destructive focus-visible:ring-destructive/30",
                              )}
                              onChange={(e) => {
                                setBgLightInput(e.target.value);
                                if (!e.target.value.trim()) patch({ checkout_bg_color_light: null });
                                else {
                                  const hex = normalizeCheckoutHexColor(e.target.value);
                                  if (hex) patch({ checkout_bg_color_light: hex });
                                }
                              }}
                              onBlur={() => {
                                if (bgLightInvalid) {
                                  setBgLightInput(display.checkout_bg_color_light ?? "");
                                } else {
                                  const normalized = normalizeCheckoutHexColor(bgLightInput);
                                  setBgLightInput(normalized ?? "");
                                }
                              }}
                            />
                          </div>
                        </div>
                        <div className="flex flex-col gap-1">
                          <span className="flex items-center justify-between text-[11px] text-muted-foreground">
                            <span>深色底色</span>
                            {display.checkout_bg_color_dark && !disabled && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => patch({ checkout_bg_color_dark: null })}
                                className="h-auto px-1 py-0 text-[10px] font-normal text-muted-foreground"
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
                              aria-label="自定义深色底色十六进制色值"
                              aria-invalid={bgDarkInvalid || undefined}
                              className={cn(
                                "h-7 font-mono text-[11px]",
                                bgDarkInvalid &&
                                  "border-destructive focus-visible:ring-destructive/30",
                              )}
                              onChange={(e) => {
                                setBgDarkInput(e.target.value);
                                if (!e.target.value.trim()) patch({ checkout_bg_color_dark: null });
                                else {
                                  const hex = normalizeCheckoutHexColor(e.target.value);
                                  if (hex) patch({ checkout_bg_color_dark: hex });
                                }
                              }}
                              onBlur={() => {
                                if (bgDarkInvalid) {
                                  setBgDarkInput(display.checkout_bg_color_dark ?? "");
                                } else {
                                  const normalized = normalizeCheckoutHexColor(bgDarkInput);
                                  setBgDarkInput(normalized ?? "");
                                }
                              }}
                            />
                          </div>
                        </div>
                      </div>
                      {(bgLightInvalid || bgDarkInvalid) && (
                        <p className="text-[11px] text-destructive">
                          请按 #f5f5f5 格式填写，离开输入框后会还原无效值。
                        </p>
                      )}
                    </section>

                    <section className={sectionCls("style_tokens")} data-inspector-section="style_tokens">
                      <h3 className="text-xs font-semibold text-foreground">卡片、字体和按钮</h3>
                      <div className="flex flex-col gap-2.5">
                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] text-muted-foreground">卡片材质</span>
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
                                  "h-auto w-full rounded-md border px-1.5 py-1 text-[11px] font-medium",
                                  display.checkout_card_style === c
                                    ? "border-foreground bg-accent text-foreground"
                                    : "border-border bg-card text-muted-foreground hover:bg-muted/40",
                                )}
                              >
                                {CHECKOUT_CARD_STYLE_LABELS[c]}
                              </Button>
                            ))}
                          </div>
                        </div>

                        <div className="grid grid-cols-2 gap-2">
                          <div className="flex flex-col gap-1">
                            <span className="text-[11px] text-muted-foreground">圆角大小</span>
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
                                    "h-auto w-full rounded-md border px-1 py-1 text-[11px] font-medium",
                                    display.checkout_corner_style === c
                                      ? "border-foreground bg-accent text-foreground"
                                      : "border-border bg-card text-muted-foreground hover:bg-muted/40",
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
                                    "h-auto w-full rounded-md border px-1 py-1 text-[11px] font-medium",
                                    display.checkout_font_style === f
                                      ? "border-foreground bg-accent text-foreground"
                                      : "border-border bg-card text-muted-foreground hover:bg-muted/40",
                                  )}
                                >
                                  {f === "sans" ? "无衬线" : f === "serif" ? "衬线" : "等宽"}
                                </Button>
                              ))}
                            </div>
                          </div>
                        </div>

                        <div className="flex flex-col gap-1">
                          <span className="text-[11px] text-muted-foreground">应付金额强调</span>
                          <div className="grid grid-cols-2 gap-1.5">
                            {CHECKOUT_AMOUNT_EMPHASES.map((em) => (
                              <Button
                                key={em}
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={disabled}
                                aria-pressed={display.checkout_amount_emphasis === em}
                                onClick={() => patch({ checkout_amount_emphasis: em })}
                                className={cn(
                                  "h-auto w-full rounded-md border px-2 py-1 text-[11px] font-medium",
                                  display.checkout_amount_emphasis === em
                                    ? "border-foreground bg-accent text-foreground"
                                    : "border-border bg-card text-muted-foreground hover:bg-muted/40",
                                )}
                              >
                                {CHECKOUT_AMOUNT_EMPHASIS_LABELS[em]}
                              </Button>
                            ))}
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
                                  "h-auto w-full rounded-md border px-1.5 py-1 text-[11px] font-medium",
                                  display.checkout_button_style === b
                                    ? "border-foreground bg-accent text-foreground"
                                    : "border-border bg-card text-muted-foreground hover:bg-muted/40",
                                )}
                              >
                                {CHECKOUT_BUTTON_STYLE_LABELS[b]
                                  .replace("经典", "")
                                  .replace("品牌", "")
                                  .replace("轻透", "")
                                  .replace("线性", "")}
                              </Button>
                            ))}
                          </div>
                        </div>

                        <div className="flex items-center justify-between pt-0.5">
                          <FieldLabel htmlFor={`${idPrefix}-pill`} className="text-xs font-normal text-muted-foreground">
                            胶囊按钮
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

                    <section className={sectionCls("qr")} data-inspector-section="qr">
                      <h3 className="text-xs font-semibold text-foreground">付款二维码</h3>
                      <div className="flex flex-col gap-2">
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
                                  "h-auto rounded px-2 py-0.5 text-[11px] font-medium",
                                  display.checkout_qr_dot_style === dot
                                    ? "bg-background text-foreground shadow-xs"
                                    : "text-muted-foreground",
                                )}
                              >
                                {CHECKOUT_QR_DOT_STYLE_LABELS[dot]}
                              </Button>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-muted-foreground">中心图标</span>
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
                                  "h-auto rounded px-2 py-0.5 text-[11px] font-medium",
                                  display.checkout_qr_center_badge === badge
                                    ? "bg-background text-foreground shadow-xs"
                                    : "text-muted-foreground",
                                )}
                              >
                                {CHECKOUT_QR_CENTER_BADGE_LABELS[badge]}
                              </Button>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-muted-foreground">外框</span>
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
                                  "h-auto rounded px-2 py-0.5 text-[11px] font-medium",
                                  display.checkout_qr_frame_style === frame
                                    ? "bg-background text-foreground shadow-xs"
                                    : "text-muted-foreground",
                                )}
                              >
                                {CHECKOUT_QR_FRAME_STYLE_LABELS[frame]}
                              </Button>
                            ))}
                          </div>
                        </div>
                        <div className="flex items-center justify-between gap-2">
                          <span className="text-xs text-muted-foreground">尺寸</span>
                          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
                            {CHECKOUT_QR_SIZES.map((sz) => (
                              <Button
                                key={sz}
                                type="button"
                                variant="ghost"
                                size="xs"
                                disabled={disabled}
                                aria-pressed={display.checkout_qr_size === sz}
                                onClick={() => patch({ checkout_qr_size: sz })}
                                className={cn(
                                  "h-auto rounded px-2 py-0.5 text-[11px] font-medium",
                                  display.checkout_qr_size === sz
                                    ? "bg-background text-foreground shadow-xs"
                                    : "text-muted-foreground",
                                )}
                              >
                                {CHECKOUT_QR_SIZE_LABELS[sz]}
                              </Button>
                            ))}
                          </div>
                        </div>
                        {/* QR Foreground Color */}
                        <div className="flex flex-col gap-1 border-t border-border/60 pt-2">
                          <span className="flex items-center justify-between text-[11px] text-muted-foreground">
                            <span>码点颜色（自动调整对比度）</span>
                            {display.checkout_qr_fg_color && !disabled && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                onClick={() => patch({ checkout_qr_fg_color: null })}
                                className="h-auto px-1 py-0 text-[10px] font-normal text-muted-foreground"
                              >
                                恢复炭黑
                              </Button>
                            )}
                          </span>
                          <div className="flex items-center gap-1.5">
                            <Input
                              type="color"
                              aria-label="自定义二维码前景色"
                              value={display.checkout_qr_fg_color ?? "#2f2f2c"}
                              disabled={disabled}
                              onChange={(e) => {
                                const hex = normalizeCheckoutHexColor(e.target.value);
                                if (hex) patch({ checkout_qr_fg_color: hex });
                              }}
                              className="checkout-color-input size-7 shrink-0 cursor-pointer rounded border border-border bg-transparent p-0.5 md:h-7"
                            />
                            <Input
                              value={qrFgInput}
                              disabled={disabled}
                              placeholder="默认 #2f2f2c"
                              maxLength={7}
                              aria-label="自定义二维码前景色十六进制色值"
                              aria-invalid={qrFgInvalid || undefined}
                              className={cn(
                                "h-7 flex-1 font-mono text-[11px]",
                                qrFgInvalid &&
                                  "border-destructive focus-visible:ring-destructive/30",
                              )}
                              onChange={(e) => {
                                setQrFgInput(e.target.value);
                                if (!e.target.value.trim()) patch({ checkout_qr_fg_color: null });
                                else {
                                  const hex = normalizeCheckoutHexColor(e.target.value);
                                  if (hex) patch({ checkout_qr_fg_color: hex });
                                }
                              }}
                              onBlur={() => {
                                if (qrFgInvalid) {
                                  setQrFgInput(display.checkout_qr_fg_color ?? "");
                                } else {
                                  const normalized = normalizeCheckoutHexColor(qrFgInput);
                                  setQrFgInput(normalized ?? "");
                                }
                              }}
                            />
                            {calibratedQrFg && (
                              <ColorSwatchDot hex={calibratedQrFg} />
                            )}
                          </div>
                          {qrFgInvalid && (
                            <p className="text-[11px] text-destructive">
                              请按 #1677ff 格式填写，离开输入框后会还原无效值。
                            </p>
                          )}
                        </div>
                      </div>
                    </section>
                  </>
                )}

                {/* ═══════════════════ RAIL 4: 品牌素材与图片 ═══════════════════ */}
                {tab === "assets" && (
                  <>
                    <section className={sectionCls("logo")} data-inspector-section="logo">
                      <h3 className="text-xs font-semibold text-foreground">商户 Logo</h3>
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
                              {display.checkout_logo_png_base64 ? "自定义 Logo" : "默认图标"}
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
                            tabIndex={-1}
                            aria-label="上传商户 Logo 图片文件"
                            hidden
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
                        <span className="text-xs text-muted-foreground">Logo 形状</span>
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
                                "h-auto rounded px-2 py-0.5 text-[11px] font-medium",
                                display.checkout_logo_shape === shape
                                  ? "bg-background text-foreground shadow-xs"
                                  : "text-muted-foreground",
                              )}
                            >
                              {CHECKOUT_LOGO_SHAPE_LABELS[shape]}
                            </Button>
                          ))}
                        </div>
                      </div>
                    </section>

                    <section className={sectionCls("assets")} data-inspector-section="assets">
                      <h3 className="text-xs font-semibold text-foreground">横幅、背景和客服码</h3>
                      <div className="flex items-center justify-between gap-2">
                        <span className="text-xs text-muted-foreground">横幅标题对齐</span>
                        <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
                          {CHECKOUT_BANNER_ALIGNS.map((align) => (
                            <Button
                              key={align}
                              type="button"
                              variant="ghost"
                              size="xs"
                              disabled={disabled}
                              aria-pressed={display.checkout_banner_align === align}
                              onClick={() => patch({ checkout_banner_align: align })}
                              className={cn(
                                "h-auto rounded px-2 py-0.5 text-[11px] font-medium",
                                display.checkout_banner_align === align
                                  ? "bg-background text-foreground shadow-xs"
                                  : "text-muted-foreground",
                              )}
                            >
                              {CHECKOUT_BANNER_ALIGN_LABELS[align]}
                            </Button>
                          ))}
                        </div>
                      </div>
                      <p className="text-xs leading-relaxed text-muted-foreground">
                        {effectiveAssetOwner.ownerType === "defaults"
                          ? "图片仅用于默认预览，新网站不会自动复制。"
                          : "确认发布或移除图片后立即生效。"}
                        放弃草稿不会撤销图片变更。Logo 随草稿保存。
                      </p>
                      {!assetsQuery.data && !assetsQuery.isFetching && (
                        <div className="flex items-center gap-2 text-xs text-destructive" role="alert">
                          未能读取素材版本。
                          <Button type="button" variant="outline" size="xs" onClick={() => void assetsQuery.refetch()}>
                            重新加载
                          </Button>
                        </div>
                      )}
                      <div key={ownerKey} className="flex flex-col gap-2.5">
                        <CheckoutAssetUploader
                          ownerType={effectiveAssetOwner.ownerType}
                          ownerId={effectiveAssetOwner.ownerId}
                          kind="banner"
                          ownVersion={ownAssets.banner_version}
                          effectiveVersion={effectiveAssets.banner_version}
                          previewUrl={assetUrls.banner}
                          disabled={disabled || !assetsQuery.data || assetsQuery.isFetching}
                          onRefresh={refreshAssets}
                          bannerHeight={display.checkout_banner_height}
                          onBannerHeightChange={(h) => patch({ checkout_banner_height: h })}
                        />
                        <CheckoutAssetUploader
                          ownerType={effectiveAssetOwner.ownerType}
                          ownerId={effectiveAssetOwner.ownerId}
                          kind="background"
                          ownVersion={ownAssets.background_version}
                          effectiveVersion={effectiveAssets.background_version}
                          previewUrl={assetUrls.background}
                          disabled={disabled || !assetsQuery.data || assetsQuery.isFetching}
                          onRefresh={refreshAssets}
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
                          previewUrl={assetUrls.support_qr}
                          disabled={disabled || !assetsQuery.data || assetsQuery.isFetching}
                          onRefresh={refreshAssets}
                          supportQrLabel={display.checkout_support_qr_label}
                          onSupportQrLabelChange={(label) =>
                            patch({ checkout_support_qr_label: label })
                          }
                        />
                      </div>
                    </section>
                  </>
                )}

                {/* ═══════════════════ RAIL 5: 文案、开关与内容积木 ═══════════════════ */}
                {tab === "content" && (
                  <>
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
                      <div className="flex flex-col gap-2">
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
                            placeholder="例如：会员订阅"
                            className="h-8 text-xs"
                            onChange={(e) => patch({ checkout_subtitle: e.target.value || null })}
                          />
                        </Field>
                        <div className="grid grid-cols-2 gap-2">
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
                            placeholder="例如：客服时间 9:00 至 18:00"
                            className="h-8 text-xs"
                            onChange={(e) => patch({ checkout_footer_text: e.target.value || null })}
                          />
                        </Field>
                      </div>
                    </section>

                    {/* Notice */}
                    <section className={sectionCls("notice")} data-inspector-section="notice">
                      <h3 className="text-xs font-semibold text-foreground">顶部公告提醒</h3>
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
                              "h-auto w-full rounded-md border px-1 py-1 text-[10.5px] font-medium",
                              display.checkout_notice_tone === tone
                                ? "border-foreground bg-accent text-foreground"
                                : "border-border bg-card text-muted-foreground hover:bg-muted/40",
                            )}
                          >
                            {CHECKOUT_NOTICE_TONE_LABELS[tone]}
                          </Button>
                        ))}
                      </div>
                      <Textarea
                        rows={2}
                        aria-label="顶部公告提醒文案"
                        value={display.checkout_notice ?? ""}
                        disabled={disabled}
                        maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                        placeholder="例如：本周末暂停发货"
                        className="text-xs"
                        onChange={(e) => patch({ checkout_notice: e.target.value || null })}
                      />
                    </section>

                    {/* Order & Amount toggles */}
                    <section className={sectionCls("order_meta")} data-inspector-section="order_meta">
                      <h3 className="text-xs font-semibold text-foreground">订单与金额展示</h3>
                      <FieldDescription>
                        隐藏后，持有付款链接的人仍可通过接口查看商品名称和商家订单号。
                      </FieldDescription>
                      <div className="flex flex-col gap-2">
                        {(
                          [
                            ["checkout_show_product_name", "显示商品名称"],
                            ["checkout_show_merchant_order_no", "显示商家订单号"],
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
                          <Field orientation="horizontal">
                            <FieldLabel htmlFor={`${idPrefix}-show-adj`}>显示自定义调价说明</FieldLabel>
                            <Switch
                              id={`${idPrefix}-show-adj`}
                              checked={display.checkout_show_amount_adjustment}
                              disabled={disabled}
                              onCheckedChange={(checked) => patch({ checkout_show_amount_adjustment: checked })}
                            />
                          </Field>
                          <Field data-disabled={!display.checkout_show_amount_adjustment || disabled || undefined}>
                            <FieldLabel htmlFor={`${idPrefix}-adj`}>调价说明</FieldLabel>
                            <Input
                              id={`${idPrefix}-adj`}
                              value={display.checkout_adjustment_hint ?? ""}
                              disabled={disabled || !display.checkout_show_amount_adjustment}
                              maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                              placeholder="可补充说明，支持 {amount} 与 {offset}"
                              className="h-8 text-xs"
                              onChange={(e) =>
                                patch({ checkout_adjustment_hint: e.target.value || null })
                              }
                            />
                            <FieldDescription>
                              倒计时和扫码指引始终显示。金额调整时会显示原价和差额。
                            </FieldDescription>
                          </Field>
                        </div>
                      </div>
                    </section>

                    {/* Payment Copy */}
                    <section className={sectionCls("payment_copy")} data-inspector-section="payment_copy">
                      <h3 className="text-xs font-semibold text-foreground">付款区标题与指引</h3>
                      <div className="grid grid-cols-2 gap-2">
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
                        <Field orientation="horizontal">
                          <FieldLabel htmlFor={`${idPrefix}-show-instr`}>显示自定义扫码指引</FieldLabel>
                          <Switch
                            id={`${idPrefix}-show-instr`}
                            checked={display.checkout_show_payment_instructions}
                            disabled={disabled}
                            onCheckedChange={(checked) => patch({ checkout_show_payment_instructions: checked })}
                          />
                        </Field>
                        <Field data-disabled={!display.checkout_show_payment_instructions || disabled || undefined}>
                          <FieldLabel htmlFor={`${idPrefix}-instr`}>扫码指引</FieldLabel>
                          <Textarea
                            id={`${idPrefix}-instr`}
                            rows={2}
                            value={display.checkout_payment_instructions ?? ""}
                            disabled={disabled || !display.checkout_show_payment_instructions}
                            maxLength={CHECKOUT_TEXT_MAX_LENGTH}
                            placeholder="用 {amount} 显示应付金额"
                            className="text-xs"
                            onChange={(e) =>
                              patch({ checkout_payment_instructions: e.target.value || null })
                            }
                          />
                        </Field>
                      </div>
                    </section>

                    {/* Trust Badges */}
                    <section className={sectionCls("trust_badges")} data-inspector-section="trust_badges">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold text-foreground">
                          信任标签 ({display.checkout_trust_badges.length}/{CHECKOUT_TRUST_BADGES_MAX_COUNT})
                        </h3>
                        {display.checkout_trust_badges.length < CHECKOUT_TRUST_BADGES_MAX_COUNT &&
                          !disabled && (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() =>
                                patch({
                                  checkout_trust_badges: [
                                    ...display.checkout_trust_badges,
                                    "支付宝收款",
                                  ],
                                })
                              }
                            >
                              <PlusIcon data-icon="inline-start" aria-hidden="true" />
                              添加
                            </Button>
                          )}
                      </div>
                      {display.checkout_trust_badges.length === 0 ? (
                        <p className="text-[11px] text-muted-foreground">
                          例如「支付宝收款」。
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

                    {/* Highlights */}
                    <section className={sectionCls("highlights")} data-inspector-section="highlights">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold text-foreground">
                          权益 / 须知 ({display.checkout_highlights.length}/{CHECKOUT_HIGHLIGHTS_MAX_COUNT})
                        </h3>
                        {display.checkout_highlights.length < CHECKOUT_HIGHLIGHTS_MAX_COUNT &&
                          !disabled && (
                            <Button
                              type="button"
                              variant="outline"
                              size="xs"
                              onClick={() =>
                                patch({
                                  checkout_highlights: [
                                    ...display.checkout_highlights,
                                    "如需售后，请保留付款凭证。",
                                  ],
                                })
                              }
                            >
                              <PlusIcon data-icon="inline-start" aria-hidden="true" />
                              添加
                            </Button>
                          )}
                      </div>
                      {display.checkout_highlights.length > 0 && (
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

                    {/* FAQ */}
                    <section className={sectionCls("faq")} data-inspector-section="faq">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold text-foreground">
                          常见问题 ({display.checkout_faq.length}/{CHECKOUT_FAQ_MAX_COUNT})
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
                                    a: "应付金额用于识别订单，请按页面显示的金额付款。",
                                  },
                                ],
                              })
                            }
                          >
                            <PlusIcon data-icon="inline-start" aria-hidden="true" />
                            添加
                          </Button>
                        )}
                      </div>
                      {display.checkout_faq.length > 0 && (
                        <div className="flex flex-col gap-2">
                          {display.checkout_faq.map((entry, idx) => (
                            <div
                              key={idx}
                              className="flex flex-col gap-1.5 rounded-md border border-border bg-card p-2"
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

                    {/* Terminal States & Confirmed Guide */}
                    <section className={sectionCls("terminal")} data-inspector-section="terminal">
                      <div className="flex items-center justify-between">
                        <h3 className="text-xs font-semibold text-foreground">付款成功引导卡</h3>
                        <Switch
                          aria-label="启用付款成功引导卡"
                          checked={display.checkout_confirmed_guide !== null}
                          disabled={disabled}
                          onCheckedChange={(checked) =>
                            patch({
                              checkout_confirmed_guide: checked
                                ? {
                                    title: "订单进度",
                                    body: "请在商家网站查看发货或开通进度。",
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
                            aria-label="付款成功引导标题"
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
                            aria-label="付款成功引导补充说明"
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
                              aria-label="付款成功引导按钮文字"
                              value={display.checkout_confirmed_guide.cta_label ?? ""}
                              disabled={disabled}
                              maxLength={CHECKOUT_CONFIRMED_GUIDE_CTA_MAX_LENGTH}
                              placeholder="按钮文字"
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
                              aria-label="付款成功引导跳转链接"
                              value={display.checkout_confirmed_guide.cta_url ?? ""}
                              disabled={disabled}
                              placeholder="https://..."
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

                      <Disclosure variant="bordered" label="已付款、过期、核实中和关闭提示">
                        <div className="flex flex-col gap-2">
                          <Field>
                            <FieldLabel htmlFor={`${idPrefix}-confirmed-detail`} className="text-xs">
                              付款成功说明
                            </FieldLabel>
                            <Input
                              id={`${idPrefix}-confirmed-detail`}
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
                              ["checkout_show_expired_detail", "checkout_expired_detail", "已过期提示"],
                              ["checkout_show_disputed_detail", "checkout_disputed_detail", "核实中提示"],
                              ["checkout_show_closed_detail", "checkout_closed_detail", "已关闭提示"],
                            ] as const
                          ).map(([showKey, textKey, label]) => (
                            <div key={showKey} className="flex flex-col gap-1.5">
                              <div className="flex items-center justify-between">
                                <FieldLabel
                                  htmlFor={`${idPrefix}-${showKey}`}
                                  className="text-xs font-normal text-muted-foreground"
                                >
                                  {label}
                                </FieldLabel>
                                <Switch
                                  id={`${idPrefix}-${showKey}`}
                                  checked={display[showKey]}
                                  disabled={disabled}
                                  onCheckedChange={(c) => patch({ [showKey]: Boolean(c) })}
                                />
                              </div>
                              {display[showKey] && (
                                <Input
                                  aria-label={`${label}文案`}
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
                      <h3 className="text-xs font-semibold text-foreground">语言与自动返回</h3>
                      <div className="flex flex-col gap-2">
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
                        <div className="flex items-center justify-between rounded-md border border-border bg-card px-2.5 py-1.5">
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
                                ? "border-foreground bg-accent text-foreground"
                                : "border-border bg-card text-muted-foreground",
                            )}
                          >
                            不自动返回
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
                                  ? "border-foreground bg-accent text-foreground"
                                  : "border-border bg-card text-muted-foreground",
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
                            ariaLabel="自定义自动返回秒数"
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

                {/* ═══════════════════ RAIL 6: 高级自定义 CSS 与预览数据 ═══════════════════ */}
                {tab === "code" && (
                  <>
                    <section className={sectionCls("custom_css")} data-inspector-section="custom_css">
                      <div className="flex items-center justify-between gap-2">
                        <h3 className="text-xs font-semibold text-foreground">自定义 CSS</h3>
                        {cssDraft.trim() && !disabled && (
                          <Button
                            type="button"
                            variant="ghost"
                            size="xs"
                            className="h-auto px-1 py-0 text-[11px] text-muted-foreground"
                            onClick={() => {
                              setCssDraft("");
                              patch({ checkout_custom_css: null });
                            }}
                          >
                            清空
                          </Button>
                        )}
                      </div>
                      <p className="text-[11px] leading-relaxed text-muted-foreground">
                        样式仅应用于收银台。禁用 <code className="font-mono text-[10.5px]">url()</code> 与 <code className="font-mono text-[10.5px]">@import</code>。
                      </p>

                      {/* Quick starter CSS snippets */}
                      <div className="flex flex-wrap gap-1.5">
                        {CHECKOUT_CUSTOM_CSS_SNIPPETS.map((snippet) => (
                          <Button
                            key={snippet.id}
                            type="button"
                            variant="outline"
                            size="xs"
                            disabled={disabled}
                            title={snippet.description}
                            className="h-6 px-2 text-[10.5px]"
                            onClick={() => {
                              const next = cssDraft.trim()
                                ? `${cssDraft.trim()}\n\n${snippet.css}`
                                : snippet.css;
                              setCssDraft(next);
                              const checked = sanitizeCheckoutCustomCss(next);
                              if (checked.ok) {
                                patch({ checkout_custom_css: next });
                              }
                            }}
                          >
                            + {snippet.label}
                          </Button>
                        ))}
                      </div>

                      <Textarea
                        rows={10}
                        aria-label="自定义收银台 CSS"
                        aria-invalid={!cssValidation.ok || undefined}
                        value={cssDraft}
                        disabled={disabled}
                        maxLength={CHECKOUT_CUSTOM_CSS_MAX_LENGTH}
                        placeholder={`.checkout-card {\n  border-radius: 12px;\n}`}
                        className={cn(
                          "font-mono leading-normal md:leading-relaxed",
                          !cssValidation.ok && "border-destructive focus-visible:ring-destructive/30",
                        )}
                        onChange={(e) => {
                          const next = e.target.value;
                          setCssDraft(next);
                          if (!next.trim()) {
                            patch({ checkout_custom_css: null });
                          } else {
                            const check = sanitizeCheckoutCustomCss(next);
                            if (check.ok) {
                              patch({ checkout_custom_css: next });
                            }
                          }
                        }}
                      />

                      <div className="flex items-center justify-between gap-2 text-[11px]">
                        {cssValidation.ok ? (
                          cssDraft.trim() && (
                            <span className="inline-flex items-center gap-1 text-muted-foreground">
                              <CheckCircle2Icon className="size-3.5 shrink-0" aria-hidden="true" />
                              已应用到预览
                            </span>
                          )
                        ) : (
                          <span className="inline-flex items-start gap-1 text-destructive">
                            <AlertCircleIcon className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                            <span>{cssValidation.error}</span>
                          </span>
                        )}
                        <span className="ml-auto shrink-0 font-mono text-[10.5px] text-muted-foreground">
                          {cssDraft.length}/{CHECKOUT_CUSTOM_CSS_MAX_LENGTH}
                        </span>
                      </div>
                    </section>

                    <section className={sectionCls("sample_order")} data-inspector-section="sample_order">
                      <h3 className="text-xs font-semibold text-foreground">预览订单</h3>
                      <Select
                        value={sampleId}
                        items={sampleOrders.map((s) => ({
                          value: s.id,
                          label: s.label,
                        }))}
                        onValueChange={(v) => {
                          if (typeof v === "string") setSampleId(v);
                        }}
                      >
                        <SelectTrigger aria-label="切换预览样例订单" className="h-8 text-xs">
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          <SelectGroup>
                            {sampleOrders.map((s) => (
                              <SelectItem key={s.id} value={s.id}>
                                {s.label}
                              </SelectItem>
                            ))}
                          </SelectGroup>
                        </SelectContent>
                      </Select>
                    </section>
                  </>
                )}
              </div>
            )}
          </aside>

          {/* ═══ RIGHT FULL-HEIGHT LIVE CANVAS STAGE + FLOATING INLINE EDIT DOCK ═══ */}
          <section
            className={cn(
              "checkout-preview-stage @container/canvas relative min-w-0 flex-1 flex-col overflow-hidden bg-muted/35 lg:flex lg:h-auto lg:min-h-0",
              mobilePane === "preview" ? "flex min-h-0" : "hidden",
            )}
          >
            <div className="min-h-0 flex-1 overflow-hidden">
              <CheckoutPreviewFrame
                display={display}
                fallbackBrandName={siteId ? title : undefined}
                orderState={previewState}
                viewport={viewport}
                zoomMode={zoomMode}
                theme={previewTheme}
                locale={previewLocale}
                sample={sampleOrder}
                assetUrls={assetUrls}
                activeTarget={activeTarget}
                interactiveHotspots={!disabled}
                onScaleChange={setScalePercent}
                onSelectTarget={handleSelectTarget}
                onEditTarget={handleEditTarget}
                onShortcut={handlePreviewShortcut}
              />
            </div>

            <StudioCanvasDock
              target={activeTarget}
              autoFocusTrigger={dockAutoFocus}
              display={display}
              disabled={disabled}
              onPatch={patch}
              onOpenInspector={jumpToTargetInspector}
              onDismiss={() => setActiveTarget(null)}
            />
          </section>
        </div>
      </div>

      <ConfirmDialog
        open={discardOpen}
        onOpenChange={setDiscardOpen}
        title="放弃全部修改？"
        description="将恢复到上次保存的收银台外观，未保存的修改和撤销记录都会清空。"
        confirmLabel="放弃全部修改"
        cancelLabel="继续编辑"
        destructive
        confirmDisabled={disabled || saving}
        onConfirm={() => {
          setDiscardOpen(false);
          lastCommitRef.current = null;
          setPast([]);
          setFuture([]);
          syncAllDrafts(display);
          setLastPreset(null);
          onReset?.();
        }}
      />

      {/* Fit first, then allow pixel-for-pixel inspection without leaving the preview. */}
      <Dialog open={fullscreenOpen} onOpenChange={setFullscreenOpen}>
        <DialogContent className="flex h-dvh max-h-dvh w-full max-w-none flex-col gap-0 overflow-hidden rounded-none p-0 sm:max-w-none">
          <DialogHeader className="flex shrink-0 flex-row flex-wrap items-center justify-between gap-2 border-b border-border py-2.5 pr-3 pl-3 sm:pr-12 sm:pl-4">
            <div className="flex min-w-0 flex-wrap items-center gap-2 max-sm:pr-9">
              <DialogTitle className="text-sm font-semibold">收银台预览</DialogTitle>
              <Button
                type="button"
                variant="outline"
                size="xs"
                onClick={() => setFullscreenZoom((mode) => mode === "fit" ? "100" : "fit")}
              >
                {fullscreenZoom === "fit" ? "原尺寸 1:1" : "适应窗口"}
              </Button>
            <Button
              type="button"
              variant="outline"
              size="icon-xs"
              aria-label="切换全屏预览明暗"
              aria-pressed={previewTheme === "dark"}
              onClick={() => setPreviewTheme(previewTheme === "light" ? "dark" : "light")}
            >
              {previewTheme === "dark" ? (
                <SunIcon className="size-3.5" aria-hidden="true" />
              ) : (
                <MoonIcon className="size-3.5" aria-hidden="true" />
              )}
            </Button>
            </div>
            <div className="flex min-w-0 max-w-full items-center gap-2">
              <div className="admin-scroll-fade inline-flex max-w-full flex-wrap rounded-md border border-border bg-muted/40 p-0.5">
                {PREVIEW_STATES.map((item) => (
                  <Button
                    key={item.value}
                    type="button"
                    variant="ghost"
                    size="xs"
                    aria-pressed={previewState === item.value}
                    onClick={() => switchPreviewState(item.value)}
                    className={cn(
                      "h-6 shrink-0 rounded px-1.5 sm:px-2 text-xs",
                      previewState === item.value
                        ? "bg-background font-medium text-foreground shadow-xs"
                        : "text-muted-foreground",
                    )}
                  >
                    {item.label}
                  </Button>
                ))}
              </div>
            </div>
          </DialogHeader>
          <div className="min-h-0 flex-1 overflow-hidden">
            <CheckoutPreviewFrame
              display={display}
              fallbackBrandName={siteId ? title : undefined}
              orderState={previewState}
              viewport={viewport}
              zoomMode={fullscreenZoom}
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

      {/* Reusable Theme Library Dialog */}
      <CheckoutThemeLibraryDialog
        open={themeLibraryOpen}
        onOpenChange={setThemeLibraryOpen}
        currentDisplay={display}
        currentAssetOwner={effectiveAssetOwner}
        disabled={disabled}
        onApplyTheme={(next) => {
          commitChange(next, { coalesce: false });
          syncAllDrafts(next);
          refreshAssets();
        }}
        onUnboundTheme={(removedId) => {
          if (display.checkout_theme_id === removedId) {
            patch({ checkout_theme_id: null }, { coalesce: false });
          }
        }}
      />
    </>
  );
}
