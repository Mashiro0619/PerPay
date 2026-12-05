import {
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
} from "react";
import { useMutation } from "@tanstack/react-query";
import {
  ArrowLeft,
  Clock,
  Eye,
  GripHorizontal,
  Hash,
  Languages,
  Monitor,
  Moon,
  MousePointerClick,
  Move,
  Package,
  PanelLeft,
  PanelRight,
  PanelRightClose,
  PanelRightOpen,
  Plus,
  RotateCcw,
  Save,
  SlidersHorizontal,
  Smartphone,
  Sun,
  SunMoon,
  Undo2,
  WalletCards,
} from "lucide-react";
import {
  api,
  ApiError,
  queryClient,
  result,
  type Site,
  type SiteConfiguration,
  type SitePolicy,
} from "@/api/client";
import { useDirtyDraft } from "@/drafts";
import { Link } from "@/navigation";
import { useSuccessToast } from "@/components/Feedback";
import { ErrorNotice } from "@/components/request-state";
import { SiteConfigurationConflicts } from "@/components/site-configuration-conflicts";
import {
  CHECKOUT_PREVIEW_STATES,
  CheckoutDisplayPreview,
  type CheckoutDisplayTarget,
  type CheckoutPreviewState,
  type CheckoutPreviewTheme,
  type CheckoutPreviewViewport,
} from "@/components/CheckoutDisplayPreview";
import { CheckoutDesktopLayoutPicker } from "@/components/CheckoutDesktopLayoutPicker";
import { CheckoutAutoReturnField } from "@/components/CheckoutAutoReturnField";
import { CheckoutBrandAccentPicker } from "@/components/CheckoutBrandAccentPicker";
import { CheckoutLocalePicker } from "@/components/CheckoutLocalePicker";
import { CheckoutLogoUpload } from "@/components/CheckoutLogoUpload";
import { CheckoutDisplayTemplateActions } from "@/components/CheckoutDisplayTemplateActions";
import { useCompactViewport } from "@/components/admin/mobile-filter-sheet";
import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Badge } from "@/components/ui/badge";
import { Button, buttonVariants } from "@/components/ui/button";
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
  FieldError,
  FieldGroup,
  FieldLabel,
  FieldLegend,
  FieldSet,
} from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import {
  InputGroup,
  InputGroupAddon,
  InputGroupButton,
  InputGroupTextarea,
} from "@/components/ui/input-group";
import {
  Select,
  SelectContent,
  SelectGroup,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Separator } from "@/components/ui/separator";
import { Spinner } from "@/components/ui/spinner";
import { Switch } from "@/components/ui/switch";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group";
import { isOperationResultUnknown, useOperationWait } from "@/hooks/use-operation-wait";
import { waitForOperation } from "@/lib/operation-timeout";
import {
  mergeSiteConfiguration,
  resolveSiteConflicts,
  type SiteConflictChoices,
} from "@/lib/site-configuration";
import { siteEditorKey } from "@/lib/site-editor-query";
import { cn } from "@/lib/utils";
import {
  CHECKOUT_HELP_LABEL_MAX_LENGTH,
  CHECKOUT_TEXT_MAX_LENGTH,
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_COPY,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
  DEFAULT_CHECKOUT_HELP_LABEL,
  DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
  isCheckoutBrandAccent,
} from "../../../src/shared/checkout-display";
import {
  DEFAULT_CHECKOUT_LOCALE,
  isCheckoutLocale,
} from "../../../src/shared/checkout-i18n";

type DisplayToggleKey =
  | "checkout_show_brand"
  | "checkout_show_product_name"
  | "checkout_show_merchant_order_no"
  | "checkout_show_countdown"
  | "checkout_show_amount_adjustment"
  | "checkout_show_alipay_launch"
  | "checkout_show_locale_toggle"
  | "checkout_show_theme_toggle";

type DisplayCopyToggleKey =
  | "checkout_show_payment_instructions"
  | "checkout_show_expired_detail"
  | "checkout_show_disputed_detail"
  | "checkout_show_closed_detail";

type DisplayCopyKey =
  | "checkout_payment_instructions"
  | "checkout_adjustment_hint"
  | "checkout_notice"
  | "checkout_confirmed_detail"
  | "checkout_expired_detail"
  | "checkout_disputed_detail"
  | "checkout_closed_detail";

const COPY_TOGGLE_TO_COPY_KEY: Readonly<
  Record<DisplayCopyToggleKey, DisplayCopyKey>
> = {
  checkout_show_payment_instructions: "checkout_payment_instructions",
  checkout_show_expired_detail: "checkout_expired_detail",
  checkout_show_disputed_detail: "checkout_disputed_detail",
  checkout_show_closed_detail: "checkout_closed_detail",
};

type InspectorTab = "current" | "common" | "brand";

interface ModuleItemSpec {
  readonly key: DisplayToggleKey;
  readonly label: string;
  readonly shortLabel: string;
  readonly description: string;
  readonly icon: typeof Package;
  readonly defaultChecked?: boolean;
  readonly previewState?: CheckoutPreviewState;
  readonly previewViewport?: CheckoutPreviewViewport;
  readonly onlyViewport?: CheckoutPreviewViewport;
}

interface CopyItemSpec {
  readonly key: DisplayCopyKey;
  readonly label: string;
  readonly shortLabel?: string;
  readonly placeholder: string;
  readonly footerHint?: string;
  readonly collapsedHint?: string;
  readonly token?: { readonly text: string; readonly label: string };
  readonly previewState?: CheckoutPreviewState;
  readonly optionalToggle?: boolean;
  readonly toggleKey?: DisplayCopyToggleKey;
}

const COMMON_MODULE_ITEMS: ReadonlyArray<ModuleItemSpec> = [
  {
    key: "checkout_show_brand",
    label: "显示顶部品牌与名称",
    shortLabel: "品牌与名称",
    description: "在收银台左上角展示商户 Logo 与收银台名称；关闭时浏览器标题仍保留名称。",
    icon: WalletCards,
  },
  {
    key: "checkout_show_product_name",
    label: "显示商品名称",
    shortLabel: "商品名称",
    description: "在订单信息区展示商品名称。",
    icon: Package,
  },
  {
    key: "checkout_show_merchant_order_no",
    label: "显示商家订单号",
    shortLabel: "商家订单号",
    description: "在订单信息区展示商家订单号，点击即可复制。",
    icon: Hash,
  },
  {
    key: "checkout_show_locale_toggle",
    label: "显示顶部语言切换",
    shortLabel: "语言切换",
    description: "在收银台右上角展示语言切换菜单，方便买家切换简中、繁中或英文（默认关闭）。",
    icon: Languages,
    defaultChecked: false,
  },
  {
    key: "checkout_show_theme_toggle",
    label: "显示顶部外观切换",
    shortLabel: "外观切换",
    description: "在收银台右上角展示浅色/深色切换。",
    icon: SunMoon,
  },
];

const STATE_MODULE_ITEMS: ReadonlyArray<ModuleItemSpec> = [
  {
    key: "checkout_show_countdown",
    label: "显示剩余支付倒计时",
    shortLabel: "支付倒计时",
    description: "在待付款页右上角展示剩余支付时间标签。",
    icon: Clock,
    previewState: "UNPAID",
  },
  {
    key: "checkout_show_amount_adjustment",
    label: "显示金额微调明细",
    shortLabel: "微调明细",
    description: "展示原价与自动核对微调拆解（关闭时同时隐藏微调提示文案）。",
    icon: SlidersHorizontal,
    previewState: "UNPAID",
  },
  {
    key: "checkout_show_alipay_launch",
    label: "显示“打开支付宝”按钮",
    shortLabel: "打开支付宝",
    description: "手机端待付款页提供一键跳转支付宝。",
    icon: Smartphone,
    previewState: "UNPAID",
    previewViewport: "mobile",
    onlyViewport: "mobile",
  },
];

const ALL_MODULE_ITEMS: ReadonlyArray<ModuleItemSpec> = [
  ...COMMON_MODULE_ITEMS,
  ...STATE_MODULE_ITEMS,
];

const STATE_COPY_ITEMS: Readonly<
  Record<CheckoutPreviewState, ReadonlyArray<CopyItemSpec>>
> = {
  UNPAID: [
    {
      key: "checkout_payment_instructions",
      label: "待付款指引文案",
      shortLabel: "待付款指引",
      placeholder: DEFAULT_CHECKOUT_COPY.paymentInstructionsDesktop,
      footerHint: "留空按设备使用默认指引",
      token: { text: "{amount}", label: "插入实付金额占位符" },
      previewState: "UNPAID",
      toggleKey: "checkout_show_payment_instructions",
    },
    {
      key: "checkout_adjustment_hint",
      label: "金额微调提示文案",
      placeholder: "例如：为自动核对已微调 +{offset}，请按此金额付款",
      footerHint: "留空不额外展示",
      token: { text: "{offset}", label: "插入微调金额占位符" },
      previewState: "UNPAID",
    },
  ],
  CONFIRMED: [
    {
      key: "checkout_confirmed_detail",
      label: "付款成功说明",
      placeholder: "例如：权益已自动生效，请点击返回商家查看。",
      footerHint: "留空不展示说明",
      collapsedHint: "默认关闭；开启后可在付款成功页展示自定义说明。",
      previewState: "CONFIRMED",
      optionalToggle: true,
    },
  ],
  EXPIRED: [
    {
      key: "checkout_expired_detail",
      label: "付款时间已过说明",
      shortLabel: "已过期说明",
      placeholder: DEFAULT_CHECKOUT_COPY.expiredDetail,
      footerHint: "留空使用系统默认说明",
      previewState: "EXPIRED",
      toggleKey: "checkout_show_expired_detail",
    },
  ],
  DISPUTED: [
    {
      key: "checkout_disputed_detail",
      label: "付款待商家核实说明",
      shortLabel: "待核实说明",
      placeholder: DEFAULT_CHECKOUT_COPY.disputedDetail,
      footerHint: "留空使用系统默认说明",
      previewState: "DISPUTED",
      toggleKey: "checkout_show_disputed_detail",
    },
  ],
  CLOSED: [
    {
      key: "checkout_closed_detail",
      label: "订单已关闭说明",
      shortLabel: "已关闭说明",
      placeholder: DEFAULT_CHECKOUT_COPY.closedDetail,
      footerHint: "留空使用系统默认说明",
      previewState: "CLOSED",
      toggleKey: "checkout_show_closed_detail",
    },
  ],
};

const COMMON_NOTICE_ITEM: CopyItemSpec = {
  key: "checkout_notice",
  label: "收银台自定义公告",
  placeholder: "例如：付款后 1 分钟内自动发货，如有疑问请联系客服。",
  footerHint: "展示在订单信息区底部，留空不展示",
};

const ALL_COPY_ITEMS: ReadonlyArray<CopyItemSpec> = [
  ...STATE_COPY_ITEMS.UNPAID,
  ...STATE_COPY_ITEMS.CONFIRMED,
  ...STATE_COPY_ITEMS.EXPIRED,
  ...STATE_COPY_ITEMS.DISPUTED,
  ...STATE_COPY_ITEMS.CLOSED,
  COMMON_NOTICE_ITEM,
];

const PREVIEW_STATE_LABEL: Readonly<Record<CheckoutPreviewState, string>> =
  Object.fromEntries(
    CHECKOUT_PREVIEW_STATES.map((item) => [item.value, item.label]),
  ) as Record<CheckoutPreviewState, string>;

function normalizeDisplay(display: SitePolicy["display"]): SitePolicy["display"] {
  return {
    ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
    ...display,
  };
}

function targetTab(target: string): InspectorTab {
  if (
    target === "checkout_name" ||
    target === "checkout_logo_png_base64" ||
    target === "checkout_brand_accent" ||
    target === "checkout_locale" ||
    target === "checkout_help_url" ||
    target === "checkout_help_label"
  ) {
    return "brand";
  }
  if (
    target === "checkout_show_brand" ||
    target === "checkout_show_product_name" ||
    target === "checkout_show_merchant_order_no" ||
    target === "checkout_show_locale_toggle" ||
    target === "checkout_show_theme_toggle" ||
    target === "checkout_notice"
  ) {
    return "common";
  }
  return "current";
}

function targetViewport(
  target: CheckoutDisplayTarget,
): CheckoutPreviewViewport | undefined {
  if (target === "checkout_show_alipay_launch") return "mobile";
  if (target === "checkout_desktop_layout") return "desktop";
  return undefined;
}

function targetPreviewState(
  target: CheckoutDisplayTarget,
): CheckoutPreviewState | undefined {
  switch (target) {
    case "checkout_show_countdown":
    case "checkout_show_amount_adjustment":
    case "checkout_show_alipay_launch":
    case "checkout_payment_instructions":
    case "checkout_adjustment_hint":
      return "UNPAID";
    case "checkout_auto_return_seconds":
    case "checkout_confirmed_detail":
      return "CONFIRMED";
    case "checkout_expired_detail":
      return "EXPIRED";
    case "checkout_disputed_detail":
      return "DISPUTED";
    case "checkout_closed_detail":
      return "CLOSED";
    default:
      return undefined;
  }
}

function isSiteRevisionConflict(error: unknown) {
  return (
    error instanceof ApiError &&
    error.status === 409 &&
    error.code === "site_revision_conflict"
  );
}

const DEFAULT_PANEL_WIDTH = 368;
const MIN_PANEL_WIDTH = 320;
const MAX_PANEL_WIDTH = 520;
const PANEL_MARGIN = 12;
const DRAG_THRESHOLD_PX = 4;

export function CheckoutDisplayStudio({
  site,
  returnTo,
  onCacheSite,
}: {
  site: Site;
  returnTo?: string;
  onCacheSite: (site: Site, signal?: AbortSignal) => Promise<Site>;
}) {
  const studioId = useId();
  const compactViewport = useCompactViewport();
  const [stackedStudio, setStackedStudio] = useState(() =>
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(max-width: 63.999rem)").matches
      : false,
  );
  useEffect(() => {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") return;
    const mq = window.matchMedia("(max-width: 63.999rem)");
    const onChange = () => setStackedStudio(mq.matches);
    onChange();
    mq.addEventListener("change", onChange);
    return () => mq.removeEventListener("change", onChange);
  }, []);
  const run = useOperationWait();
  const setFeedback = useSuccessToast();
  const studioBodyRef = useRef<HTMLDivElement>(null);
  const inspectorRef = useRef<HTMLDivElement>(null);
  const inspectorScrollRef = useRef<HTMLDivElement>(null);
  const reloadController = useRef<AbortController | null>(null);
  const mounted = useRef(true);
  const announcementTimer = useRef<number | null>(null);
  const dragStateRef = useRef<{
    pointerId: number;
    startX: number;
    startY: number;
    originX: number;
    originY: number;
    active: boolean;
  } | null>(null);
  const resizeStateRef = useRef<{
    pointerId: number;
    startX: number;
    startWidth: number;
    originPos: { x: number; y: number } | null;
    edge: "left" | "right";
  } | null>(null);

  const [saved, setSaved] = useState(site);
  const [draftDisplay, setDraftDisplay] = useState<SitePolicy["display"]>(() =>
    normalizeDisplay(structuredClone(site.configuration.policy.display)),
  );
  const [previewState, setPreviewState] =
    useState<CheckoutPreviewState>("UNPAID");
  const [viewport, setViewport] = useState<CheckoutPreviewViewport>(() =>
    typeof window !== "undefined" &&
    typeof window.matchMedia === "function" &&
    window.matchMedia("(max-width: 639px)").matches
      ? "mobile"
      : "desktop",
  );
  const [previewTheme, setPreviewTheme] =
    useState<CheckoutPreviewTheme>("auto");
  const [mobilePane, setMobilePane] = useState<"preview" | "inspector">("preview");
  const [panelCollapsed, setPanelCollapsed] = useState(false);
  const [panelDock, setPanelDock] = useState<"right" | "left">("right");
  const [panelPos, setPanelPos] = useState<{ x: number; y: number } | null>(null);
  const [panelWidth, setPanelWidth] = useState(DEFAULT_PANEL_WIDTH);
  const [panelDragging, setPanelDragging] = useState(false);
  const [panelResizing, setPanelResizing] = useState(false);
  const [panelAnnouncement, setPanelAnnouncement] = useState("");
  const [inspectorTab, setInspectorTab] = useState<InspectorTab>("current");
  const [activeTarget, setActiveTarget] =
    useState<CheckoutDisplayTarget | null>(null);
  const [nameChecked, setNameChecked] = useState(false);
  const [confirmedDetailEnabled, setConfirmedDetailEnabled] = useState(() =>
    Boolean(site.configuration.policy.display.checkout_confirmed_detail),
  );

  const [needsReview, setNeedsReview] = useState(false);
  const [review, setReview] = useState<
    ({ site: Site } & ReturnType<typeof mergeSiteConfiguration>) | null
  >(null);
  const [choices, setChoices] = useState<SiteConflictChoices>({});
  const [logoProcessing, setLogoProcessing] = useState(false);
  const [logoResetToken, setLogoResetToken] = useState(0);

  const resolvedReturnTo =
    returnTo ??
    "/sites/" + encodeURIComponent(saved.client_id) + "/settings/basic";

  useLayoutEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      reloadController.current?.abort();
      if (announcementTimer.current !== null) {
        window.clearTimeout(announcementTimer.current);
      }
    };
  }, []);

  const announcePanel = (message: string) => {
    setPanelAnnouncement(message);
    if (announcementTimer.current !== null) {
      window.clearTimeout(announcementTimer.current);
    }
    announcementTimer.current = window.setTimeout(() => {
      setPanelAnnouncement("");
      announcementTimer.current = null;
    }, 1200);
  };

  const clampPanelWidth = (width: number) => {
    const bodyWidth = studioBodyRef.current?.clientWidth || window.innerWidth;
    const maxAllowed = Math.min(
      MAX_PANEL_WIDTH,
      Math.max(MIN_PANEL_WIDTH, bodyWidth - PANEL_MARGIN * 2),
    );
    return Math.round(Math.max(MIN_PANEL_WIDTH, Math.min(width, maxAllowed)));
  };

  const clampPanelPosition = (x: number, y: number, widthOverride?: number) => {
    const body = studioBodyRef.current;
    const panel = inspectorRef.current;
    const bodyWidth = body?.clientWidth || window.innerWidth;
    const bodyHeight = body?.clientHeight || window.innerHeight;
    const effectiveWidth = Math.min(
      widthOverride ?? panel?.offsetWidth ?? panelWidth,
      Math.max(0, bodyWidth - PANEL_MARGIN * 2),
    );
    const effectiveHeight = Math.min(
      panel?.offsetHeight || 0,
      Math.max(0, bodyHeight - PANEL_MARGIN * 2),
    );
    const maxX = Math.max(PANEL_MARGIN, bodyWidth - effectiveWidth - PANEL_MARGIN);
    const maxY = Math.max(PANEL_MARGIN, bodyHeight - effectiveHeight - PANEL_MARGIN);
    return {
      x: Math.round(Math.max(PANEL_MARGIN, Math.min(x, maxX))),
      y: Math.round(Math.max(PANEL_MARGIN, Math.min(y, maxY))),
    };
  };

  const currentPanelCoordinates = () => {
    if (panelPos) return panelPos;
    const body = studioBodyRef.current;
    const panel = inspectorRef.current;
    if (body && panel) {
      const bodyRect = body.getBoundingClientRect();
      const panelRect = panel.getBoundingClientRect();
      if (bodyRect.width > 0 && panelRect.width > 0) {
        return {
          x: Math.round(panelRect.left - bodyRect.left),
          y: Math.round(panelRect.top - bodyRect.top),
        };
      }
    }
    const bodyWidth = body?.clientWidth || window.innerWidth;
    return {
      x:
        panelDock === "left"
          ? PANEL_MARGIN
          : Math.max(PANEL_MARGIN, bodyWidth - panelWidth - PANEL_MARGIN),
      y: PANEL_MARGIN,
    };
  };

  const movePanelBy = (dx: number, dy: number, announcement?: string) => {
    const origin = currentPanelCoordinates();
    const next = clampPanelPosition(origin.x + dx, origin.y + dy);
    setPanelPos(next);
    if (announcement) announcePanel(announcement);
  };

  const dockPanel = (side: "left" | "right") => {
    setPanelCollapsed(false);
    setPanelDock(side);
    setPanelPos(null);
    announcePanel(side === "left" ? "配置面板已停靠左侧" : "配置面板已停靠右侧");
  };

  const resetPanelLayout = () => {
    setPanelCollapsed(false);
    setPanelDock("right");
    setPanelPos(null);
    setPanelWidth(DEFAULT_PANEL_WIDTH);
    announcePanel("配置面板已恢复默认位置与宽度");
  };

  const togglePanelCollapsed = () => {
    setPanelCollapsed((current) => {
      const next = !current;
      announcePanel(next ? "配置面板已折叠" : "配置面板已展开");
      return next;
    });
  };

  useEffect(() => {
    const reclamp = () => {
      setPanelWidth((current) => clampPanelWidth(current));
      setPanelPos((current) =>
        current ? clampPanelPosition(current.x, current.y) : null,
      );
    };
    window.addEventListener("resize", reclamp);
    return () => window.removeEventListener("resize", reclamp);
  }, [panelWidth]);

  useEffect(() => {
    if (!panelPos || panelCollapsed) return;
    const frame = requestAnimationFrame(() => {
      setPanelPos((current) =>
        current ? clampPanelPosition(current.x, current.y) : null,
      );
    });
    return () => cancelAnimationFrame(frame);
  }, [inspectorTab, panelCollapsed, panelWidth]);

  const savedNormalized = normalizeDisplay(saved.configuration.policy.display);
  const draftNormalized = normalizeDisplay(draftDisplay);
  const dirty =
    JSON.stringify(draftNormalized) !== JSON.stringify(savedNormalized);
  const clearDraft = useDirtyDraft(dirty || logoProcessing);

  const buildConfiguration = (
    base: SiteConfiguration,
    display: SitePolicy["display"],
  ): SiteConfiguration => {
    const next = structuredClone(base);
    next.policy.display = structuredClone(display);
    return next;
  };

  const save = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async () => {
      if (draftDisplay.checkout_name.trim() === "") {
        setNameChecked(true);
        setPanelCollapsed(false);
        setMobilePane("inspector");
        setInspectorTab("brand");
        setActiveTarget("checkout_name");
        requestAnimationFrame(() => {
          inspectorRef.current
            ?.querySelector<HTMLElement>('[data-studio-control="checkout_name"]')
            ?.focus();
        });
        throw new Error("请输入收银台名称。");
      }
      void queryClient.invalidateQueries({
        queryKey: siteEditorKey(saved.client_id),
        refetchType: "none",
      });
      const configuration = buildConfiguration(
        saved.configuration,
        draftDisplay,
      );
      return run((signal) =>
        result(
          api.updateSite({
            path: { clientId: saved.client_id },
            body: { revision: saved.revision, configuration },
            signal,
          }),
        ),
      );
    },
    onError: (error) => {
      if (!isSiteRevisionConflict(error) && !isOperationResultUnknown(error)) {
        return;
      }
      void queryClient.invalidateQueries({
        queryKey: siteEditorKey(saved.client_id),
        refetchType: "none",
      });
      if (!mounted.current) return;
      setNeedsReview(true);
      setReview(null);
      setChoices({});
      setFeedback("");
      setPanelCollapsed(false);
      setMobilePane("inspector");
      if (inspectorScrollRef.current) inspectorScrollRef.current.scrollTop = 0;
    },
    onSuccess: async (response) => {
      await onCacheSite(response.data);
      void queryClient.invalidateQueries({ queryKey: ["sites"] });
      if (!mounted.current) return;
      setSaved(response.data);
      setDraftDisplay(
        normalizeDisplay(structuredClone(response.data.configuration.policy.display)),
      );
      setConfirmedDetailEnabled(
        Boolean(response.data.configuration.policy.display.checkout_confirmed_detail),
      );
      setNameChecked(false);
      setNeedsReview(false);
      setReview(null);
      setChoices({});
      setLogoResetToken((token) => token + 1);
      clearDraft();
      setFeedback("收银台展示配置已保存");
    },
  });

  function applyReview(nextSite: Site, configuration: SiteConfiguration) {
    setSaved(nextSite);
    setDraftDisplay(normalizeDisplay(structuredClone(configuration.policy.display)));
    setConfirmedDetailEnabled(Boolean(configuration.policy.display.checkout_confirmed_detail));
    setReview(null);
    setChoices({});
    setNeedsReview(false);
    setLogoResetToken((token) => token + 1);
    save.reset();
    const aligned =
      JSON.stringify(normalizeDisplay(configuration.policy.display)) ===
      JSON.stringify(normalizeDisplay(nextSite.configuration.policy.display));
    setFeedback(
      aligned
        ? "已重新读取，当前收银台展示配置与服务器一致。"
        : "最新配置已合并，尚未保存",
    );
  }

  const reload = useMutation({
    networkMode: "always",
    retry: false,
    mutationFn: async () => {
      const controller = new AbortController();
      reloadController.current = controller;
      try {
        return await waitForOperation(controller, async (signal) => {
          const response = await result(
            api.getSite({ path: { clientId: saved.client_id }, signal }),
          );
          signal.throwIfAborted();
          return onCacheSite(response.data, signal);
        });
      } finally {
        if (reloadController.current === controller) {
          reloadController.current = null;
        }
      }
    },
    onSuccess: (latestSite) => {
      if (!latestSite || !mounted.current) return;
      const merged = mergeSiteConfiguration(
        saved.configuration,
        buildConfiguration(saved.configuration, draftDisplay),
        latestSite.configuration,
        "display",
      );
      setChoices({});
      if (merged.conflicts.length) {
        setReview({ site: latestSite, ...merged });
      } else {
        applyReview(latestSite, merged.configuration);
      }
    },
  });

  const busy = save.isPending || reload.isPending;
  const writeResultUnknown = isOperationResultUnknown(save.error);
  const requiresReview =
    writeResultUnknown ||
    needsReview ||
    Boolean(review) ||
    (site.revision > saved.revision && dirty);

  // Sync cleanly when the site prop updates (e.g. saved from the overlay modal).
  useEffect(() => {
    if (busy || site.client_id !== saved.client_id) {
      if (site.client_id !== saved.client_id) {
        reloadController.current?.abort();
        setSaved(site);
        setDraftDisplay(
          normalizeDisplay(structuredClone(site.configuration.policy.display)),
        );
        setConfirmedDetailEnabled(
          Boolean(site.configuration.policy.display.checkout_confirmed_detail),
        );
        setNameChecked(false);
        setActiveTarget(null);
        setNeedsReview(false);
        setReview(null);
        setChoices({});
        setLogoProcessing(false);
        setFeedback("");
        save.reset();
        reload.reset();
      }
      return;
    }
    if (site.revision <= saved.revision) return;
    if (dirty || logoProcessing || needsReview) {
      setNeedsReview(true);
      if (review && site.revision > review.site.revision) {
        setReview(null);
        setChoices({});
      }
      return;
    }
    setSaved(site);
    setDraftDisplay(
      normalizeDisplay(structuredClone(site.configuration.policy.display)),
    );
    setConfirmedDetailEnabled(
      Boolean(site.configuration.policy.display.checkout_confirmed_detail),
    );
    setLogoResetToken((token) => token + 1);
  }, [site, saved, dirty, logoProcessing, needsReview, review, busy, save, reload]);

  const apiErrors = save.error instanceof ApiError ? save.error.fields : {};
  const fieldError = (field: CheckoutDisplayTarget | DisplayCopyToggleKey) => {
    if (
      field === "checkout_name" &&
      nameChecked &&
      draftDisplay.checkout_name.trim() === ""
    ) {
      return "请输入收银台名称。";
    }
    return (
      apiErrors["configuration.policy.display." + field] ??
      apiErrors["policy.display." + field]
    );
  };

  useEffect(() => {
    if (!save.error) return;
    setPanelCollapsed(false);
    setMobilePane("inspector");
    if (!(save.error instanceof ApiError)) {
      if (inspectorScrollRef.current) inspectorScrollRef.current.scrollTop = 0;
      return;
    }
    const first = Object.keys(save.error.fields)[0];
    if (!first) {
      if (inspectorScrollRef.current) inspectorScrollRef.current.scrollTop = 0;
      return;
    }
    const match = first.match(/display\.([a-z0-9_]+)$/);
    const rawKey = match?.[1];
    if (!rawKey) return;
    const key = (
      rawKey in COPY_TOGGLE_TO_COPY_KEY
        ? COPY_TOGGLE_TO_COPY_KEY[rawKey as DisplayCopyToggleKey]
        : rawKey
    ) as CheckoutDisplayTarget;
    setInspectorTab(targetTab(rawKey));
    const nextState = targetPreviewState(key);
    if (nextState) setPreviewState(nextState);
    const nextViewport = targetViewport(key);
    if (nextViewport) setViewport(nextViewport);
    setActiveTarget(key);
    requestAnimationFrame(() => {
      inspectorRef.current
        ?.querySelector<HTMLElement>(`[data-studio-control="${key}"]`)
        ?.focus();
    });
  }, [save.error]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (!(event.ctrlKey || event.metaKey) || event.altKey || event.shiftKey) {
        return;
      }
      if (event.key.toLowerCase() !== "s") return;
      event.preventDefault();
      if (!busy && !logoProcessing && !requiresReview && dirty) {
        save.mutate();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [busy, logoProcessing, requiresReview, dirty, save]);

  const updateDisplay = (
    edit: (next: SitePolicy["display"]) => void,
  ) => {
    if (busy || requiresReview) return;
    setDraftDisplay((current) => {
      const next = normalizeDisplay(structuredClone(current));
      edit(next);
      return next;
    });
    setFeedback("");
    save.reset();
  };

  const handleSelectTarget = (target: CheckoutDisplayTarget) => {
    setActiveTarget(target);
    setPanelCollapsed(false);
    setMobilePane("inspector");
    const nextTab = targetTab(target);
    setInspectorTab(nextTab);
    const nextState = targetPreviewState(target);
    if (nextState) setPreviewState(nextState);
    const nextViewport = targetViewport(target);
    if (nextViewport) setViewport(nextViewport);
    if (target === "checkout_confirmed_detail" && !busy && !requiresReview) {
      setConfirmedDetailEnabled(true);
    }
    requestAnimationFrame(() => {
      const control = inspectorRef.current?.querySelector<HTMLElement>(
        `[data-studio-control="${target}"]`,
      );
      control?.scrollIntoView({ block: "nearest", behavior: "smooth" });
      control?.focus();
    });
  };

  const hiddenRestoreItems: ReadonlyArray<{
    readonly toggleKey: DisplayToggleKey | DisplayCopyToggleKey;
    readonly target: CheckoutDisplayTarget;
    readonly shortLabel: string;
    readonly previewState?: CheckoutPreviewState;
    readonly previewViewport?: CheckoutPreviewViewport;
  }> = [
    ...ALL_MODULE_ITEMS.filter((item) => draftNormalized[item.key] === false).map(
      (item) => ({
        toggleKey: item.key,
        target: item.key,
        shortLabel: item.shortLabel,
        previewState: item.previewState,
        previewViewport: item.previewViewport,
      }),
    ),
    ...ALL_COPY_ITEMS
      .filter(
        (item): item is CopyItemSpec & { readonly toggleKey: DisplayCopyToggleKey } =>
          Boolean(item.toggleKey && draftNormalized[item.toggleKey] === false),
      )
      .map((item) => ({
        toggleKey: item.toggleKey,
        target: item.key,
        shortLabel: item.shortLabel ?? item.label,
        previewState: item.previewState,
      })),
  ];

  const currentStateModules = STATE_MODULE_ITEMS.filter(
    (item) =>
      item.previewState === previewState &&
      (!item.onlyViewport || item.onlyViewport === viewport),
  );
  const currentStateCopyItems = STATE_COPY_ITEMS[previewState];
  const currentStateLabel = PREVIEW_STATE_LABEL[previewState];
  const hasCurrentStateCustomCopy = currentStateCopyItems.some(
    (item) =>
      Boolean(draftNormalized[item.key]) ||
      Boolean(item.toggleKey && draftNormalized[item.toggleKey] === false) ||
      Boolean(item.optionalToggle && confirmedDetailEnabled),
  );

  const resetCurrentStateCopy = () => {
    if (previewState === "CONFIRMED") {
      setConfirmedDetailEnabled(false);
    }
    updateDisplay((next) => {
      for (const item of currentStateCopyItems) {
        next[item.key] = null;
        if (item.toggleKey) {
          next[item.toggleKey] = true;
        }
      }
    });
  };

  const renderModuleRow = (item: ModuleItemSpec) => {
    const Icon = item.icon;
    const checked = draftNormalized[item.key] ?? (item.defaultChecked ?? true);
    const switchId = `${studioId}-${item.key}`;
    const hintId = `${switchId}-hint`;
    const active = activeTarget === item.key;
    return (
      <div
        key={item.key}
        className={cn(
          "settings-display-section-row checkout-studio-module-row",
          active && "checkout-studio-row-active",
        )}
        data-checked={checked || undefined}
        onMouseEnter={() => setActiveTarget(item.key)}
        onMouseLeave={() =>
          setActiveTarget((current) => (current === item.key ? null : current))
        }
      >
        <span className="checkout-studio-module-icon" aria-hidden="true">
          <Icon className="size-4" />
        </span>
        <div className="settings-display-section-copy">
          <FieldLabel htmlFor={switchId} className="settings-display-section-label">
            {item.label}
          </FieldLabel>
          <FieldDescription id={hintId} className="settings-display-section-desc">
            {item.description}
          </FieldDescription>
        </div>
        <Switch
          id={switchId}
          data-studio-control={item.key}
          disabled={busy || requiresReview}
          checked={checked}
          aria-describedby={hintId}
          onFocus={() => setActiveTarget(item.key)}
          onCheckedChange={(nextChecked) => {
            updateDisplay((next) => {
              next[item.key] = nextChecked;
            });
            setActiveTarget(item.key);
            if (item.previewState) {
              setPreviewState(item.previewState);
            }
            if (item.previewViewport) {
              setViewport(item.previewViewport);
            }
          }}
        />
      </div>
    );
  };

  const renderCopyCard = (item: CopyItemSpec) => {
    const controlId = `${studioId}-${item.key}`;
    const hintId = `${controlId}-hint`;
    const errorId = `${controlId}-error`;
    const currentValue = draftNormalized[item.key] ?? "";
    const currentLength = Array.from(currentValue).length;
    const err =
      fieldError(item.key) ??
      (item.toggleKey ? fieldError(item.toggleKey) : undefined);
    const active = activeTarget === item.key;
    const isOptionalOpen =
      !item.optionalToggle || confirmedDetailEnabled || currentValue.length > 0;
    const isToggleEnabled =
      !item.toggleKey || draftNormalized[item.toggleKey] !== false;
    const showEditor = isOptionalOpen && isToggleEnabled;
    const adjustmentDependencyOff =
      item.key === "checkout_adjustment_hint" &&
      draftNormalized.checkout_show_amount_adjustment === false;
    const collapsedText = !isToggleEnabled
      ? "已关闭，收银台不展示此文案。"
      : item.collapsedHint;
    const showFooterHint =
      showEditor &&
      !adjustmentDependencyOff &&
      Boolean(item.footerHint) &&
      !(item.token && currentValue.length > 0);
    const hasHintElement =
      (!showEditor && Boolean(collapsedText)) ||
      adjustmentDependencyOff ||
      showFooterHint;
    const describedBy =
      [hasHintElement && hintId, err && errorId].filter(Boolean).join(" ") ||
      undefined;
    const nextTokenValue = item.token
      ? currentValue
        ? `${currentValue}${item.token.text}`
        : item.key === "checkout_payment_instructions"
          ? `请严格按 ${item.token.text} 付款`
          : `为自动核对已微调 +${item.token.text}`
      : "";
    const tokenFits =
      !item.token || Array.from(nextTokenValue).length <= CHECKOUT_TEXT_MAX_LENGTH;

    return (
      <Field
        key={item.key}
        data-invalid={!!err}
        data-active={active || undefined}
        data-copy-card={item.key}
        data-collapsed={!showEditor || undefined}
        data-disabled={busy || requiresReview || undefined}
        className={cn(
          "checkout-studio-copy-card gap-2.5 rounded-xl border p-3 transition-colors",
          active && "checkout-studio-copy-card-active",
        )}
        onMouseEnter={() => setActiveTarget(item.key)}
        onMouseLeave={() =>
          setActiveTarget((current) => (current === item.key ? null : current))
        }
      >
        <div className="flex items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5">
            <FieldLabel
              htmlFor={
                (item.optionalToggle || item.toggleKey) && !showEditor
                  ? `${controlId}-toggle`
                  : controlId
              }
              className={cn(
                "truncate text-sm font-medium",
                !showEditor && "text-muted-foreground",
              )}
            >
              {item.label}
            </FieldLabel>
            {showEditor && currentValue.length > 0 && (
              <Badge
                variant="secondary"
                className="h-4.5 shrink-0 px-1.5 text-[0.625rem] font-medium"
              >
                已自定义
              </Badge>
            )}
            {!showEditor && (
              <span className="shrink-0 text-xs text-muted-foreground">
                {item.optionalToggle ? "默认关闭" : "已关闭"}
              </span>
            )}
          </div>
          {item.optionalToggle ? (
            <Switch
              id={`${controlId}-toggle`}
              data-studio-control={!isOptionalOpen ? item.key : undefined}
              aria-label={`启用${item.label}`}
              aria-invalid={!isOptionalOpen && !!err ? true : undefined}
              aria-describedby={!isOptionalOpen ? describedBy : undefined}
              disabled={busy || requiresReview}
              checked={isOptionalOpen}
              onCheckedChange={(checked) => {
                setConfirmedDetailEnabled(checked);
                setActiveTarget(item.key);
                if (item.previewState) {
                  setPreviewState(item.previewState);
                }
                if (!checked) {
                  updateDisplay((next) => {
                    next[item.key] = null;
                  });
                } else {
                  requestAnimationFrame(() => {
                    inspectorRef.current
                      ?.querySelector<HTMLElement>(
                        `[data-studio-control="${item.key}"]`,
                      )
                      ?.focus();
                  });
                }
              }}
            />
          ) : item.toggleKey ? (
            <Switch
              id={`${controlId}-toggle`}
              data-studio-control={!isToggleEnabled ? item.key : undefined}
              aria-label={`显示${item.label}`}
              aria-invalid={!isToggleEnabled && !!err ? true : undefined}
              aria-describedby={!isToggleEnabled ? describedBy : undefined}
              disabled={busy || requiresReview}
              checked={isToggleEnabled}
              onCheckedChange={(checked) => {
                updateDisplay((next) => {
                  next[item.toggleKey!] = checked;
                });
                setActiveTarget(item.key);
                if (item.previewState) {
                  setPreviewState(item.previewState);
                }
                if (checked) {
                  requestAnimationFrame(() => {
                    inspectorRef.current
                      ?.querySelector<HTMLElement>(
                        `[data-studio-control="${item.key}"]`,
                      )
                      ?.focus();
                  });
                }
              }}
            />
          ) : null}
        </div>

        {adjustmentDependencyOff && (
          <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border/70 bg-background/70 px-2.5 py-2 text-xs text-muted-foreground">
            <span id={hintId}>
              “显示金额微调明细”已关闭，开启后该提示才会在收银台展示。
            </span>
            <Button
              type="button"
              variant="outline"
              size="xs"
              disabled={busy || requiresReview}
              onClick={() => {
                updateDisplay((next) => {
                  next.checkout_show_amount_adjustment = true;
                });
                setPreviewState("UNPAID");
              }}
            >
              开启微调明细
            </Button>
          </div>
        )}

        {showEditor && (
          <InputGroup className="bg-background dark:bg-background/60">
            <InputGroupTextarea
              id={controlId}
              name={item.key}
              data-studio-control={item.key}
              aria-invalid={!!err}
              aria-describedby={describedBy}
              rows={2}
              maxLength={CHECKOUT_TEXT_MAX_LENGTH}
              placeholder={item.placeholder}
              value={currentValue}
              disabled={busy || requiresReview}
              className="checkout-studio-copy-textarea px-2.5 py-2 text-sm leading-relaxed"
              onFocus={() => {
                setActiveTarget(item.key);
                if (item.previewState) {
                  setPreviewState(item.previewState);
                }
              }}
              onChange={(event) =>
                updateDisplay((next) => {
                  next[item.key] =
                    event.target.value === "" ? null : event.target.value;
                })
              }
            />
            <InputGroupAddon
              align="block-end"
              className="flex-wrap justify-between gap-1.5 border-t border-border/60 bg-muted/25 px-2 py-1.5"
            >
              <div className="flex min-w-0 items-center gap-1.5">
                {item.token && (
                  <InputGroupButton
                    variant="secondary"
                    size="xs"
                    disabled={busy || requiresReview || !tokenFits}
                    title={item.token.label}
                    onClick={() => {
                      if (!tokenFits) return;
                      updateDisplay((next) => {
                        next[item.key] = nextTokenValue;
                      });
                      setActiveTarget(item.key);
                      if (item.previewState) {
                        setPreviewState(item.previewState);
                      }
                    }}
                  >
                    <Plus data-icon="inline-start" aria-hidden="true" />
                    <span className="text-[0.6875rem]">
                      插入 <span className="font-mono">{item.token.text}</span>
                    </span>
                  </InputGroupButton>
                )}
                {showFooterHint && (
                  <span
                    id={hintId}
                    className="truncate text-[0.6875rem] font-normal text-muted-foreground"
                  >
                    {item.footerHint}
                  </span>
                )}
              </div>
              {currentValue.length > 0 && (
                <div className="ml-auto flex shrink-0 items-center gap-1.5">
                  <span className="text-[0.6875rem] font-normal tabular-nums text-muted-foreground">
                    {currentLength}/{CHECKOUT_TEXT_MAX_LENGTH}
                  </span>
                  <InputGroupButton
                    variant="ghost"
                    size="xs"
                    aria-label={"恢复默认：" + item.label}
                    disabled={busy || requiresReview}
                    onClick={() =>
                      updateDisplay((next) => {
                        next[item.key] = null;
                      })
                    }
                  >
                    <RotateCcw data-icon="inline-start" aria-hidden="true" />
                    <span>恢复默认</span>
                  </InputGroupButton>
                </div>
              )}
            </InputGroupAddon>
          </InputGroup>
        )}

        {!showEditor && collapsedText && (
          <FieldDescription id={hintId} className="text-xs leading-relaxed">
            {collapsedText}
          </FieldDescription>
        )}
        {err && <FieldError id={errorId}>{err}</FieldError>}
      </Field>
    );
  };

  return (
    <form
      id={`${studioId}-form`}
      noValidate
      className="checkout-studio-shell flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      data-checkout-display-studio
      data-dirty={dirty || undefined}
      data-mobile-pane={mobilePane}
      onSubmit={(event) => {
        event.preventDefault();
        if (!busy && !logoProcessing && !requiresReview && dirty) save.mutate();
      }}
    >
      <div
        className="checkout-studio-topbar flex min-h-13 shrink-0 flex-wrap items-center justify-between gap-x-3 gap-y-2 border-b border-border bg-background px-3 py-2 xl:flex-nowrap xl:px-4"
        data-checkout-studio-topbar
      >
        <div className="checkout-studio-topbar-brand order-1 flex min-w-0 items-center gap-2">
          <Link
            global
            to={resolvedReturnTo}
            className={buttonVariants({
              variant: "ghost",
              size: "sm",
              className: "shrink-0",
            })}
          >
            <ArrowLeft data-icon="inline-start" aria-hidden="true" />
            <span className="max-sm:sr-only">返回网站设置</span>
            <span className="sm:hidden" aria-hidden="true">
              返回
            </span>
          </Link>
          <Separator
            orientation="vertical"
            className="h-4 shrink-0 data-vertical:self-auto"
          />
          <div className="flex min-w-0 items-baseline gap-1.5 sm:gap-2">
            <h1 className="shrink-0 text-sm font-semibold tracking-tight text-foreground">
              收银台展示
            </h1>
            <span
              className="min-w-0 truncate text-xs text-muted-foreground"
              title={saved.configuration.name}
            >
              {saved.configuration.name}
            </span>
          </div>
        </div>

        <div
          className={cn(
            "checkout-studio-topbar-controls order-3 flex min-w-0 max-w-full basis-full items-center justify-between gap-1.5 sm:flex-wrap sm:gap-2 xl:order-2 xl:basis-auto xl:flex-nowrap xl:justify-center",
          )}
          data-checkout-studio-controls
        >
          {compactViewport ? (
            <Select
              items={CHECKOUT_PREVIEW_STATES.map((item) => ({
                value: item.value,
                label: item.label,
              }))}
              value={previewState}
              onValueChange={(next) => {
                if (next) setPreviewState(next as CheckoutPreviewState);
              }}
            >
              <SelectTrigger
                aria-label="预览订单状态"
                className="h-9 min-w-0 flex-1 bg-background"
              >
                <SelectValue />
              </SelectTrigger>
              <SelectContent align="start">
                <SelectGroup>
                  {CHECKOUT_PREVIEW_STATES.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectGroup>
              </SelectContent>
            </Select>
          ) : (
            <ToggleGroup
              value={[previewState]}
              onValueChange={(values) => {
                const next = values[0] as CheckoutPreviewState | undefined;
                if (next) setPreviewState(next);
              }}
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="预览订单状态"
              className="min-w-0 max-w-full overflow-x-auto"
            >
              {CHECKOUT_PREVIEW_STATES.map((item) => (
                <ToggleGroupItem
                  key={item.value}
                  value={item.value}
                  className="shrink-0 whitespace-nowrap"
                >
                  {item.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>
          )}

          <Separator
            orientation="vertical"
            className="hidden h-4 shrink-0 data-vertical:self-auto lg:block"
          />

          <div className="flex shrink-0 items-center gap-1.5">
            <ToggleGroup
              value={[viewport]}
              onValueChange={(values) => {
                const next = values[0] as CheckoutPreviewViewport | undefined;
                if (next) setViewport(next);
              }}
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="预览设备尺寸"
              className="min-w-0 max-w-full shrink-0"
            >
              <ToggleGroupItem
                value="desktop"
                aria-label={compactViewport ? "桌面预览" : undefined}
                title="桌面预览"
                className="shrink-0 whitespace-nowrap max-sm:px-2!"
              >
                <Monitor data-icon={compactViewport ? undefined : "inline-start"} className="size-3.5" aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">桌面</span>
              </ToggleGroupItem>
              <ToggleGroupItem
                value="mobile"
                aria-label={compactViewport ? "手机预览" : undefined}
                title="手机预览"
                className="shrink-0 whitespace-nowrap max-sm:px-2!"
              >
                <Smartphone data-icon={compactViewport ? undefined : "inline-start"} className="size-3.5" aria-hidden="true" />
                <span className="sr-only sm:not-sr-only">手机</span>
              </ToggleGroupItem>
            </ToggleGroup>

            <ToggleGroup
              value={[previewTheme]}
              onValueChange={(values) => {
                const next = values[0] as CheckoutPreviewTheme | undefined;
                if (next) setPreviewTheme(next);
              }}
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="预览浅色或深色外观"
              data-preview-theme-switch
              className="min-w-0 max-w-full shrink-0"
            >
              <ToggleGroupItem
                value="auto"
                aria-label="预览外观：跟随后台"
                title="跟随后台主题"
                className="shrink-0 px-2"
              >
                <SunMoon className="size-3.5" aria-hidden="true" />
              </ToggleGroupItem>
              <ToggleGroupItem
                value="light"
                aria-label="预览外观：浅色"
                title="浅色预览"
                className="shrink-0 px-2"
              >
                <Sun className="size-3.5" aria-hidden="true" />
              </ToggleGroupItem>
              <ToggleGroupItem
                value="dark"
                aria-label="预览外观：深色"
                title="深色预览"
                className="shrink-0 px-2"
              >
                <Moon className="size-3.5" aria-hidden="true" />
              </ToggleGroupItem>
            </ToggleGroup>
          </div>
        </div>

        <div className="checkout-studio-topbar-actions order-2 flex shrink-0 items-center gap-1.5 sm:gap-2 xl:order-3">
          <CheckoutDisplayTemplateActions
            currentSiteId={saved.client_id}
            currentDisplay={draftNormalized}
            disabled={busy || logoProcessing || requiresReview}
            onApplyToDraft={(nextDisplay, sourceLabel) => {
              setDraftDisplay(normalizeDisplay(nextDisplay));
              setConfirmedDetailEnabled(
                Boolean(nextDisplay.checkout_confirmed_detail),
              );
              setNameChecked(false);
              setLogoResetToken((token) => token + 1);
              save.reset();
              setFeedback(
                `已套用${sourceLabel}的外观到草稿，预览确认后请点击保存配置。`,
              );
            }}
          />
          <Button
            type="button"
            variant={panelCollapsed ? "outline" : "ghost"}
            size="sm"
            className="hidden lg:inline-flex"
            aria-expanded={!panelCollapsed}
            aria-controls={`${studioId}-inspector`}
            onClick={togglePanelCollapsed}
          >
            {panelCollapsed ? (
              <PanelRightOpen aria-hidden="true" data-icon="inline-start" />
            ) : (
              <PanelRightClose aria-hidden="true" data-icon="inline-start" />
            )}
            <span>{panelCollapsed ? "展开配置" : "折叠配置"}</span>
          </Button>
          <Separator
            orientation="vertical"
            className="hidden h-4 shrink-0 data-vertical:self-auto lg:block"
          />
          {dirty ? (
            <Badge variant="warning" className="max-sm:hidden">未保存</Badge>
          ) : (
            <span className="hidden text-xs text-muted-foreground xl:inline">
              已同步
            </span>
          )}
          {!stackedStudio && (
            <>
              {dirty && (
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  className="hidden lg:inline-flex"
                  disabled={busy || requiresReview}
                  onClick={() => {
                    setDraftDisplay(
                      normalizeDisplay(
                        structuredClone(saved.configuration.policy.display),
                      ),
                    );
                    setConfirmedDetailEnabled(
                      Boolean(
                        saved.configuration.policy.display.checkout_confirmed_detail,
                      ),
                    );
                    setNameChecked(false);
                    setLogoResetToken((token) => token + 1);
                    save.reset();
                    setFeedback("");
                  }}
                >
                  <Undo2 aria-hidden="true" data-icon="inline-start" />
                  撤销
                </Button>
              )}
              <Button
                type="submit"
                size="sm"
                className="hidden lg:inline-flex"
                disabled={busy || logoProcessing || requiresReview || !dirty}
                title={
                  logoProcessing
                    ? "正在压缩 Logo，完成后即可保存"
                    : "保存配置（Ctrl/Cmd + S）"
                }
              >
                {save.isPending ? (
                  <Spinner aria-hidden="true" data-icon="inline-start" />
                ) : (
                  <Save aria-hidden="true" data-icon="inline-start" />
                )}
                {save.isPending ? "保存中…" : "保存配置"}
              </Button>
            </>
          )}
        </div>
      </div>

      <div className="sr-only" aria-live="polite">
        {panelAnnouncement}
      </div>

      <div
        ref={studioBodyRef}
        className="checkout-studio-body relative flex min-h-0 min-w-0 flex-1 flex-col"
        data-inspector-dock={panelCollapsed || panelPos !== null ? "none" : panelDock}
        style={
          panelCollapsed || panelPos !== null
            ? undefined
            : ({ "--studio-panel-w": `${panelWidth}px` } as React.CSSProperties)
        }
      >
        <div
          className="checkout-studio-canvas-column flex min-h-0 min-w-0 flex-1 flex-col"
          data-checkout-studio-canvas
        >
          <div className="checkout-studio-canvas-scroll flex min-h-0 flex-1 flex-col overflow-y-auto overscroll-contain">
            <CheckoutDisplayPreview
              display={draftNormalized}
              previewState={previewState}
              onPreviewStateChange={setPreviewState}
              viewport={viewport}
              onViewportChange={setViewport}
              previewTheme={previewTheme}
              onPreviewThemeChange={setPreviewTheme}
              activeTarget={activeTarget}
              onSelectTarget={handleSelectTarget}
              hideToolbar
              fullscreen
            />
          </div>

          <div
            className="checkout-studio-canvas-footer flex shrink-0 flex-wrap items-center justify-between gap-2 border-t border-border bg-card px-4 py-2 text-xs text-muted-foreground"
            data-checkout-studio-hint
          >
            <span className="inline-flex items-center gap-1.5">
              <MousePointerClick className="size-3.5 shrink-0" aria-hidden="true" />
              <span>点击预览画布中的任意元素，可直达对应配置</span>
            </span>
            {hiddenRestoreItems.length > 0 && (
              <div
                className="flex flex-wrap items-center gap-1.5"
                aria-label="已隐藏项快捷恢复"
              >
                <span className="text-muted-foreground">已隐藏：</span>
                {hiddenRestoreItems.map((item) => (
                  <Button
                    key={item.toggleKey}
                    type="button"
                    variant="outline"
                    size="xs"
                    disabled={busy || requiresReview}
                    className="h-auto rounded-full bg-muted px-2.5 text-foreground hover:bg-muted/80"
                    onClick={() => {
                      updateDisplay((next) => {
                        next[item.toggleKey] = true;
                      });
                      setActiveTarget(item.target);
                      if (item.previewState) setPreviewState(item.previewState);
                      if (item.previewViewport) setViewport(item.previewViewport);
                    }}
                  >
                    <Plus data-icon="inline-start" aria-hidden="true" />
                    <span>{item.shortLabel}</span>
                  </Button>
                ))}
              </div>
            )}
          </div>
        </div>

        {(() => {
          const resizeEdge: "left" | "right" =
            panelPos === null && panelDock === "left" ? "right" : "left";
          const inspectorStyle = {
            "--studio-panel-w": `${panelWidth}px`,
            ...(panelPos
              ? {
                  "--studio-panel-x": `${panelPos.x}px`,
                  "--studio-panel-y": `${panelPos.y}px`,
                }
              : {}),
          } as CSSProperties;
          return (
            <div
              id={`${studioId}-inspector`}
              ref={inspectorRef}
              style={inspectorStyle}
              className="checkout-studio-inspector flex min-h-0 min-w-0 flex-col bg-card"
              data-checkout-studio-inspector
              data-panel-collapsed={panelCollapsed || undefined}
              data-panel-dock={panelDock}
              data-panel-floating={panelPos !== null || undefined}
              data-panel-dragging={panelDragging || undefined}
              data-panel-resizing={panelResizing || undefined}
            >
              <div
                role="separator"
                tabIndex={0}
                aria-orientation="vertical"
                aria-label="拖动调整配置面板宽度，可使用左右方向键调整"
                aria-valuemin={MIN_PANEL_WIDTH}
                aria-valuemax={MAX_PANEL_WIDTH}
                aria-valuenow={panelWidth}
                data-studio-resize-handle={resizeEdge}
                className={cn(
                  "checkout-studio-resize-handle hidden lg:block",
                  resizeEdge === "left" ? "left-0" : "right-0",
                )}
                onDoubleClick={() => {
                  setPanelWidth(DEFAULT_PANEL_WIDTH);
                  announcePanel("配置面板宽度已恢复默认");
                }}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
                  event.preventDefault();
                  const step = event.shiftKey ? 40 : 16;
                  const delta =
                    resizeEdge === "left"
                      ? event.key === "ArrowLeft"
                        ? step
                        : -step
                      : event.key === "ArrowRight"
                        ? step
                        : -step;
                  const nextWidth = clampPanelWidth(panelWidth + delta);
                  setPanelWidth(nextWidth);
                  if (panelPos && resizeEdge === "left") {
                    const widthDelta = nextWidth - panelWidth;
                    setPanelPos(
                      clampPanelPosition(
                        panelPos.x - widthDelta,
                        panelPos.y,
                        nextWidth,
                      ),
                    );
                  }
                }}
                onPointerDown={(event) => {
                  if (event.button !== 0) return;
                  event.preventDefault();
                  resizeStateRef.current = {
                    pointerId: event.pointerId,
                    startX: event.clientX,
                    startWidth: panelWidth,
                    originPos: panelPos ? { ...panelPos } : null,
                    edge: resizeEdge,
                  };
                  setPanelResizing(true);
                  event.currentTarget.setPointerCapture?.(event.pointerId);
                }}
                onPointerMove={(event) => {
                  const resize = resizeStateRef.current;
                  if (!resize || resize.pointerId !== event.pointerId) return;
                  const dx = event.clientX - resize.startX;
                  const rawWidth =
                    resize.edge === "left"
                      ? resize.startWidth - dx
                      : resize.startWidth + dx;
                  const nextWidth = clampPanelWidth(rawWidth);
                  setPanelWidth(nextWidth);
                  if (resize.originPos && resize.edge === "left") {
                    const widthDelta = nextWidth - resize.startWidth;
                    setPanelPos(
                      clampPanelPosition(
                        resize.originPos.x - widthDelta,
                        resize.originPos.y,
                        nextWidth,
                      ),
                    );
                  }
                }}
                onPointerUp={() => {
                  if (!resizeStateRef.current) return;
                  resizeStateRef.current = null;
                  setPanelResizing(false);
                }}
                onPointerCancel={() => {
                  resizeStateRef.current = null;
                  setPanelResizing(false);
                }}
                onLostPointerCapture={() => {
                  resizeStateRef.current = null;
                  setPanelResizing(false);
                }}
              />

              <div
                className="checkout-studio-panel-header hidden shrink-0 items-center justify-between gap-1 border-b border-border bg-muted/30 px-2 py-1.5 lg:flex"
                data-checkout-studio-panel-header
              >
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  data-studio-drag-handle
                  data-dragging={panelDragging || undefined}
                  aria-label="拖动配置面板，可使用方向键移动位置"
                  title="按住拖动面板位置，双击重置，聚焦后可用方向键微调"
                  className="checkout-studio-drag-handle h-7 min-w-0 flex-1 justify-start gap-1.5 px-1.5 text-xs font-semibold text-foreground hover:bg-muted/70"
                  onDoubleClick={resetPanelLayout}
                  onKeyDown={(event) => {
                    if (
                      event.key !== "ArrowLeft" &&
                      event.key !== "ArrowRight" &&
                      event.key !== "ArrowUp" &&
                      event.key !== "ArrowDown"
                    ) {
                      return;
                    }
                    event.preventDefault();
                    const step = event.shiftKey ? 64 : 24;
                    if (event.key === "ArrowLeft") movePanelBy(-step, 0, "配置面板已向左移动");
                    else if (event.key === "ArrowRight") movePanelBy(step, 0, "配置面板已向右移动");
                    else if (event.key === "ArrowUp") movePanelBy(0, -step, "配置面板已向上移动");
                    else movePanelBy(0, step, "配置面板已向下移动");
                  }}
                  onPointerDown={(event) => {
                    if (event.button !== 0) return;
                    const origin = currentPanelCoordinates();
                    dragStateRef.current = {
                      pointerId: event.pointerId,
                      startX: event.clientX,
                      startY: event.clientY,
                      originX: origin.x,
                      originY: origin.y,
                      active: false,
                    };
                    event.currentTarget.setPointerCapture?.(event.pointerId);
                  }}
                  onPointerMove={(event) => {
                    const drag = dragStateRef.current;
                    if (!drag || drag.pointerId !== event.pointerId) return;
                    const dx = event.clientX - drag.startX;
                    const dy = event.clientY - drag.startY;
                    if (!drag.active) {
                      if (Math.hypot(dx, dy) < DRAG_THRESHOLD_PX) return;
                      drag.active = true;
                      setPanelDragging(true);
                    }
                    setPanelPos(clampPanelPosition(drag.originX + dx, drag.originY + dy));
                  }}
                  onPointerUp={() => {
                    if (!dragStateRef.current) return;
                    const moved = dragStateRef.current.active;
                    dragStateRef.current = null;
                    setPanelDragging(false);
                    if (moved) announcePanel("配置面板位置已更新");
                  }}
                  onPointerCancel={() => {
                    dragStateRef.current = null;
                    setPanelDragging(false);
                  }}
                  onLostPointerCapture={() => {
                    dragStateRef.current = null;
                    setPanelDragging(false);
                  }}
                >
                  <GripHorizontal
                    className="size-3.5 shrink-0 text-muted-foreground"
                    aria-hidden="true"
                  />
                  <span className="truncate">收银台配置</span>
                </Button>

                <div className="flex shrink-0 items-center gap-0.5">
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          type="button"
                          variant="ghost"
                          size="icon-xs"
                          aria-label="调整配置面板位置"
                          title="停靠或微调面板位置"
                        />
                      }
                    >
                      <Move className="size-3.5" aria-hidden="true" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end" className="w-44">
                      <DropdownMenuGroup>
                        <DropdownMenuItem onClick={() => dockPanel("left")}>
                          <PanelLeft aria-hidden="true" />
                          停靠左侧
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => dockPanel("right")}>
                          <PanelRight aria-hidden="true" />
                          停靠右侧
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem onClick={() => movePanelBy(-48, 0, "配置面板已向左移动")}>
                          向左移动
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => movePanelBy(48, 0, "配置面板已向右移动")}>
                          向右移动
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => movePanelBy(0, -48, "配置面板已向上移动")}>
                          向上移动
                        </DropdownMenuItem>
                        <DropdownMenuItem onClick={() => movePanelBy(0, 48, "配置面板已向下移动")}>
                          向下移动
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                      <DropdownMenuSeparator />
                      <DropdownMenuGroup>
                        <DropdownMenuItem onClick={resetPanelLayout}>
                          <RotateCcw aria-hidden="true" />
                          重置位置与宽度
                        </DropdownMenuItem>
                      </DropdownMenuGroup>
                    </DropdownMenuContent>
                  </DropdownMenu>

                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="折叠配置面板"
                    title="折叠配置面板"
                    onClick={togglePanelCollapsed}
                  >
                    <PanelRightClose className="size-3.5" aria-hidden="true" />
                  </Button>
                </div>
              </div>

              <Tabs
            value={inspectorTab}
            onValueChange={(value) => {
              if (value === "current" || value === "common" || value === "brand") {
                setInspectorTab(value);
              }
            }}
            className="flex min-h-0 flex-1 flex-col gap-0"
          >
            <div className="checkout-studio-inspector-tabs shrink-0 border-b border-border bg-card px-4 py-2.5">
              <TabsList
                aria-label="收银台可视化编辑分组"
                className="grid w-full grid-cols-3"
                activateOnFocus={false}
              >
                <TabsTrigger value="current">当前页面</TabsTrigger>
                <TabsTrigger value="common">通用元素</TabsTrigger>
                <TabsTrigger value="brand">品牌</TabsTrigger>
              </TabsList>
            </div>

            <div
              ref={inspectorScrollRef}
              className="checkout-studio-inspector-scroll flex min-h-0 flex-1 flex-col gap-3.5 overflow-y-auto overscroll-contain px-4 py-4"
            >
              <ErrorNotice
                error={
                  save.error instanceof ApiError ||
                  (save.error instanceof Error &&
                    save.error.message !== "请输入收银台名称。")
                    ? save.error
                    : null
                }
              />
              <ErrorNotice error={reload.error} />

              {requiresReview && (
                <Alert role="alert">
                  <AlertTitle>
                    {writeResultUnknown ? "保存结果待确认" : "网站配置已变更"}
                  </AlertTitle>
                  <AlertDescription className="flex flex-col items-start gap-2">
                    <p>
                      {writeResultUnknown
                        ? "你的修改已保留。请读取最新配置核对保存结果，再决定是否重新提交。"
                        : "你的展示修改已保留。读取最新配置将合并无冲突项，冲突项需人工核对。"}
                    </p>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => reload.mutate()}
                    >
                      {reload.isPending && (
                        <Spinner aria-hidden="true" data-icon="inline-start" />
                      )}
                      {reload.isPending ? "正在读取…" : "读取最新配置并核对"}
                    </Button>
                  </AlertDescription>
                </Alert>
              )}

              {review && (
                <SiteConfigurationConflicts
                  conflicts={review.conflicts}
                  choices={choices}
                  onChoose={setChoices}
                  disabled={busy}
                  saveLabel="保存配置"
                  onApply={() => {
                    const resolved = resolveSiteConflicts(
                      review.configuration,
                      review.conflicts,
                      choices,
                    );
                    if (resolved) applyReview(review.site, resolved);
                  }}
                />
              )}

              <TabsContent value="current" className="flex-none">
                <FieldSet disabled={busy || requiresReview} className="gap-4">
                  <FieldLegend className="sr-only">
                    当前页面配置（{currentStateLabel} ·{" "}
                    {viewport === "desktop" ? "桌面端" : "手机端"}）
                  </FieldLegend>

                  <div
                    className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-border/70 bg-muted/25 px-3 py-2"
                    data-studio-context-bar
                  >
                    <div className="flex min-w-0 items-center gap-2">
                      <Badge variant="secondary">{currentStateLabel}</Badge>
                      <span className="inline-flex items-center gap-1 text-xs text-muted-foreground">
                        {viewport === "desktop" ? (
                          <Monitor className="size-3.5 shrink-0" aria-hidden="true" />
                        ) : (
                          <Smartphone className="size-3.5 shrink-0" aria-hidden="true" />
                        )}
                        <span>{viewport === "desktop" ? "桌面端" : "手机端"}</span>
                      </span>
                    </div>
                    {hasCurrentStateCustomCopy && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="xs"
                        disabled={busy || requiresReview}
                        className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                        onClick={resetCurrentStateCopy}
                      >
                        <RotateCcw aria-hidden="true" data-icon="inline-start" />
                        恢复本页默认
                      </Button>
                    )}
                  </div>

                  {viewport === "desktop" && (
                    <div className="checkout-studio-group-card">
                      <CheckoutDesktopLayoutPicker
                        value={
                          draftNormalized.checkout_desktop_layout ??
                          DEFAULT_CHECKOUT_DESKTOP_LAYOUT
                        }
                        disabled={busy || requiresReview}
                        error={fieldError("checkout_desktop_layout")}
                        active={activeTarget === "checkout_desktop_layout"}
                        onHoverChange={(hovering) =>
                          setActiveTarget((current) =>
                            hovering
                              ? "checkout_desktop_layout"
                              : current === "checkout_desktop_layout"
                                ? null
                                : current,
                          )
                        }
                        onFocus={() => setActiveTarget("checkout_desktop_layout")}
                        onChange={(layout) => {
                          updateDisplay((next) => {
                            next.checkout_desktop_layout = layout;
                          });
                          setActiveTarget("checkout_desktop_layout");
                          setViewport("desktop");
                        }}
                      />
                    </div>
                  )}

                  {(currentStateModules.length > 0 ||
                    previewState === "CONFIRMED") && (
                    <div className="flex flex-col gap-2">
                      <p className="px-0.5 text-xs font-medium text-muted-foreground">
                        {previewState === "CONFIRMED"
                          ? "付款成功行为"
                          : `${currentStateLabel}显示项`}
                      </p>
                      <div
                        className="settings-display-sections"
                        role="group"
                        aria-label={
                          previewState === "CONFIRMED"
                            ? "付款成功行为配置"
                            : `${currentStateLabel}显示模块开关`
                        }
                      >
                        {currentStateModules.map(renderModuleRow)}
                        {previewState === "CONFIRMED" && (
                          <CheckoutAutoReturnField
                            value={
                              draftNormalized.checkout_auto_return_seconds ??
                              null
                            }
                            disabled={busy || requiresReview}
                            error={fieldError("checkout_auto_return_seconds")}
                            active={
                              activeTarget === "checkout_auto_return_seconds"
                            }
                            showIcon
                            onHoverChange={(hovering) =>
                              setActiveTarget((current) =>
                                hovering
                                  ? "checkout_auto_return_seconds"
                                  : current === "checkout_auto_return_seconds"
                                    ? null
                                    : current,
                              )
                            }
                            onFocus={() => {
                              setActiveTarget("checkout_auto_return_seconds");
                              setPreviewState("CONFIRMED");
                            }}
                            onChange={(nextSeconds) => {
                              updateDisplay((next) => {
                                next.checkout_auto_return_seconds = nextSeconds;
                              });
                              setActiveTarget("checkout_auto_return_seconds");
                              setPreviewState("CONFIRMED");
                            }}
                          />
                        )}
                      </div>
                      {previewState === "UNPAID" && viewport === "desktop" && (
                        <Button
                          type="button"
                          variant="ghost"
                          size="xs"
                          className="h-auto w-fit justify-start px-1.5 py-1 text-xs text-muted-foreground hover:text-foreground"
                          onClick={() => {
                            setViewport("mobile");
                            setActiveTarget("checkout_show_alipay_launch");
                          }}
                        >
                          <Smartphone
                            data-icon="inline-start"
                            aria-hidden="true"
                          />
                          切换手机端可配置“打开支付宝”按钮
                        </Button>
                      )}
                    </div>
                  )}

                  <div className="flex flex-col gap-2">
                    <p className="px-0.5 text-xs font-medium text-muted-foreground">
                      {currentStateLabel}文案
                    </p>
                    <div className="flex flex-col gap-2.5">
                      {currentStateCopyItems.map(renderCopyCard)}
                    </div>
                  </div>
                </FieldSet>
              </TabsContent>

              <TabsContent value="common" className="flex-none">
                <FieldSet disabled={busy || requiresReview} className="gap-4">
                  <FieldLegend className="sr-only">
                    跨状态通用元素与公告
                  </FieldLegend>

                  <div className="flex flex-col gap-2">
                    <p className="px-0.5 text-xs font-medium text-muted-foreground">
                      页面通用模块
                    </p>
                    <div
                      className="settings-display-sections"
                      role="group"
                      aria-label="收银台通用显示模块开关"
                    >
                      {COMMON_MODULE_ITEMS.map(renderModuleRow)}
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <p className="px-0.5 text-xs font-medium text-muted-foreground">
                      通用公告
                    </p>
                    {renderCopyCard(COMMON_NOTICE_ITEM)}
                  </div>
                </FieldSet>
              </TabsContent>

              <TabsContent value="brand" className="flex-none">
                <FieldSet disabled={busy || requiresReview} className="gap-4">
                  <FieldLegend className="sr-only">收银台品牌与帮助</FieldLegend>

                  <div className="flex flex-col gap-2">
                    <p className="px-0.5 text-xs font-medium text-muted-foreground">
                      品牌与语言
                    </p>
                    <div className="checkout-studio-group-card">
                      <FieldGroup className="gap-4">
                        <Field
                          data-invalid={!!fieldError("checkout_name")}
                          className={cn(
                            "checkout-studio-field",
                            activeTarget === "checkout_name" &&
                              "checkout-studio-field-active",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <FieldLabel htmlFor={`${studioId}-checkout_name`}>
                              收银台名称
                            </FieldLabel>
                            <Button
                              type="button"
                              variant="ghost"
                              size="xs"
                              className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                              disabled={busy || requiresReview}
                              onClick={() =>
                                updateDisplay((next) => {
                                  next.checkout_show_brand =
                                    draftNormalized.checkout_show_brand === false;
                                })
                              }
                            >
                              {draftNormalized.checkout_show_brand === false
                                ? "显示顶部品牌区"
                                : "隐藏顶部品牌区"}
                            </Button>
                          </div>
                          <Input
                            id={`${studioId}-checkout_name`}
                            name="checkout_name"
                            data-studio-control="checkout_name"
                            aria-invalid={!!fieldError("checkout_name")}
                            aria-describedby={
                              [
                                draftNormalized.checkout_show_brand === false &&
                                  `${studioId}-checkout_name-hint`,
                                fieldError("checkout_name") &&
                                  `${studioId}-checkout_name-error`,
                              ]
                                .filter(Boolean)
                                .join(" ") || undefined
                            }
                            required
                            maxLength={40}
                            value={draftNormalized.checkout_name}
                            onFocus={() => setActiveTarget("checkout_name")}
                            onBlur={() => setNameChecked(true)}
                            onChange={(event) => {
                              if (event.target.value.trim()) setNameChecked(false);
                              updateDisplay((next) => {
                                next.checkout_name = event.target.value;
                              });
                            }}
                          />
                          {draftNormalized.checkout_show_brand === false && (
                            <FieldDescription id={`${studioId}-checkout_name-hint`}>
                              收银台左上角品牌区（Logo 与名称）已隐藏，此名称仍用于浏览器标题栏。
                            </FieldDescription>
                          )}
                          {fieldError("checkout_name") && (
                            <FieldError id={`${studioId}-checkout_name-error`}>
                              {fieldError("checkout_name")}
                            </FieldError>
                          )}
                        </Field>

                        <CheckoutLogoUpload
                          key={saved.client_id}
                          value={draftNormalized.checkout_logo_png_base64 ?? null}
                          disabled={busy || requiresReview}
                          error={fieldError("checkout_logo_png_base64")}
                          active={activeTarget === "checkout_logo_png_base64"}
                          resetToken={logoResetToken}
                          onFocus={() =>
                            setActiveTarget("checkout_logo_png_base64")
                          }
                          onProcessingChange={setLogoProcessing}
                          onChange={(nextLogo) => {
                            updateDisplay((next) => {
                              next.checkout_logo_png_base64 = nextLogo;
                            });
                            setActiveTarget("checkout_logo_png_base64");
                          }}
                        />

                        <CheckoutBrandAccentPicker
                          value={
                            isCheckoutBrandAccent(
                              draftNormalized.checkout_brand_accent,
                            )
                              ? draftNormalized.checkout_brand_accent
                              : DEFAULT_CHECKOUT_BRAND_ACCENT
                          }
                          disabled={busy || requiresReview}
                          error={fieldError("checkout_brand_accent")}
                          active={activeTarget === "checkout_brand_accent"}
                          onFocus={() =>
                            setActiveTarget("checkout_brand_accent")
                          }
                          onChange={(nextAccent) => {
                            updateDisplay((next) => {
                              next.checkout_brand_accent = nextAccent;
                            });
                            setActiveTarget("checkout_brand_accent");
                          }}
                        />

                        <CheckoutLocalePicker
                          value={
                            isCheckoutLocale(draftNormalized.checkout_locale)
                              ? draftNormalized.checkout_locale
                              : DEFAULT_CHECKOUT_LOCALE
                          }
                          disabled={busy || requiresReview}
                          error={fieldError("checkout_locale")}
                          active={activeTarget === "checkout_locale"}
                          onFocus={() => setActiveTarget("checkout_locale")}
                          onChange={(nextLocale) => {
                            updateDisplay((next) => {
                              next.checkout_locale = nextLocale;
                            });
                            setActiveTarget("checkout_locale");
                          }}
                        />
                      </FieldGroup>
                    </div>
                  </div>

                  <div className="flex flex-col gap-2">
                    <p className="px-0.5 text-xs font-medium text-muted-foreground">
                      帮助入口
                    </p>
                    <div className="checkout-studio-group-card">
                      <FieldGroup className="gap-4">
                        <Field
                          data-invalid={!!fieldError("checkout_help_url")}
                          className={cn(
                            "checkout-studio-field",
                            activeTarget === "checkout_help_url" &&
                              "checkout-studio-field-active",
                          )}
                        >
                          <FieldLabel htmlFor={`${studioId}-checkout_help_url`}>
                            帮助链接
                          </FieldLabel>
                          <Input
                            id={`${studioId}-checkout_help_url`}
                            name="checkout_help_url"
                            data-studio-control="checkout_help_url"
                            autoCorrect="off"
                            autoCapitalize="none"
                            spellCheck={false}
                            aria-invalid={!!fieldError("checkout_help_url")}
                            aria-describedby={
                              [
                                `${studioId}-checkout_help_url-hint`,
                                fieldError("checkout_help_url") &&
                                  `${studioId}-checkout_help_url-error`,
                              ]
                                .filter(Boolean)
                                .join(" ")
                            }
                            type="url"
                            placeholder="https://help.example.com"
                            value={draftNormalized.checkout_help_url ?? ""}
                            onFocus={() => setActiveTarget("checkout_help_url")}
                            onChange={(event) =>
                              updateDisplay((next) => {
                                next.checkout_help_url =
                                  event.target.value.trim() === ""
                                    ? null
                                    : event.target.value;
                              })
                            }
                          />
                          <FieldDescription
                            id={`${studioId}-checkout_help_url-hint`}
                          >
                            配置后会展示在收银台页面右下角，方便付款人联系商家客服或查看指引。
                          </FieldDescription>
                          {fieldError("checkout_help_url") && (
                            <FieldError id={`${studioId}-checkout_help_url-error`}>
                              {fieldError("checkout_help_url")}
                            </FieldError>
                          )}
                        </Field>

                        <Field
                          data-invalid={!!fieldError("checkout_help_label")}
                          className={cn(
                            "checkout-studio-field",
                            activeTarget === "checkout_help_label" &&
                              "checkout-studio-field-active",
                          )}
                        >
                          <div className="flex items-center justify-between gap-2">
                            <FieldLabel
                              htmlFor={`${studioId}-checkout_help_label`}
                            >
                              帮助链接文案
                            </FieldLabel>
                            {draftNormalized.checkout_help_label && (
                              <Button
                                type="button"
                                variant="ghost"
                                size="xs"
                                aria-label="恢复默认：帮助链接文案"
                                className="h-auto px-1.5 py-0.5 text-xs text-muted-foreground hover:text-foreground"
                                disabled={busy || requiresReview}
                                onClick={() =>
                                  updateDisplay((next) => {
                                    next.checkout_help_label = null;
                                  })
                                }
                              >
                                恢复默认
                              </Button>
                            )}
                          </div>
                          <Input
                            id={`${studioId}-checkout_help_label`}
                            name="checkout_help_label"
                            data-studio-control="checkout_help_label"
                            aria-invalid={!!fieldError("checkout_help_label")}
                            aria-describedby={
                              [
                                `${studioId}-checkout_help_label-hint`,
                                fieldError("checkout_help_label") &&
                                  `${studioId}-checkout_help_label-error`,
                              ]
                                .filter(Boolean)
                                .join(" ")
                            }
                            maxLength={CHECKOUT_HELP_LABEL_MAX_LENGTH}
                            placeholder={`默认：${DEFAULT_CHECKOUT_HELP_LABEL}`}
                            value={draftNormalized.checkout_help_label ?? ""}
                            onFocus={() =>
                              setActiveTarget("checkout_help_label")
                            }
                            onChange={(event) =>
                              updateDisplay((next) => {
                                next.checkout_help_label =
                                  event.target.value === ""
                                    ? null
                                    : event.target.value;
                              })
                            }
                          />
                          <FieldDescription
                            id={`${studioId}-checkout_help_label-hint`}
                          >
                            仅在配置有效帮助链接后展示；留空使用“
                            {DEFAULT_CHECKOUT_HELP_LABEL}”。
                          </FieldDescription>
                          {fieldError("checkout_help_label") && (
                            <FieldError
                              id={`${studioId}-checkout_help_label-error`}
                            >
                              {fieldError("checkout_help_label")}
                            </FieldError>
                          )}
                        </Field>
                      </FieldGroup>
                    </div>
                  </div>
                </FieldSet>
              </TabsContent>
            </div>
          </Tabs>
            </div>
          );
        })()}
      </div>

      {/* Unified mobile/tablet (< 64rem) bottom dock: pane switcher + undo + save */}
      <div
        className="checkout-studio-mobile-bottombar fixed inset-x-0 bottom-0 z-30 flex items-center justify-between gap-2 border-t border-border bg-background/95 px-3 pt-2 backdrop-blur-md supports-[backdrop-filter]:bg-background/85 lg:hidden"
        data-checkout-studio-mobile-switch
      >
        <ToggleGroup
          value={[mobilePane]}
          onValueChange={(values) => {
            const next = values[0];
            if (next === "preview" || next === "inspector") {
              setMobilePane(next);
            }
          }}
          variant="outline"
          size="sm"
          spacing={0}
          aria-label="切换预览或配置视图"
          className="grid shrink-0 grid-cols-2"
        >
          <ToggleGroupItem
            value="preview"
            className="min-h-9 min-w-16 justify-center bg-muted/50 px-2.5 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-xs dark:aria-pressed:bg-zinc-800"
          >
            <Eye data-icon="inline-start" aria-hidden="true" />
            <span>预览</span>
          </ToggleGroupItem>
          <ToggleGroupItem
            value="inspector"
            className="min-h-9 min-w-16 justify-center bg-muted/50 px-2.5 text-xs text-muted-foreground aria-pressed:bg-background aria-pressed:font-medium aria-pressed:text-foreground aria-pressed:shadow-xs dark:aria-pressed:bg-zinc-800"
          >
            <SlidersHorizontal data-icon="inline-start" aria-hidden="true" />
            <span>配置</span>
          </ToggleGroupItem>
        </ToggleGroup>

        {stackedStudio && (
          <div className="flex min-w-0 items-center justify-end gap-1.5">
            {dirty && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-9 shrink-0 px-2.5"
                disabled={busy || requiresReview}
                onClick={() => {
                  setDraftDisplay(
                    normalizeDisplay(
                      structuredClone(saved.configuration.policy.display),
                    ),
                  );
                  setConfirmedDetailEnabled(
                    Boolean(
                      saved.configuration.policy.display.checkout_confirmed_detail,
                    ),
                  );
                  setNameChecked(false);
                  setLogoResetToken((token) => token + 1);
                  save.reset();
                  setFeedback("");
                }}
              >
                <Undo2 aria-hidden="true" data-icon="inline-start" />
                撤销
              </Button>
            )}
            <Button
              type="submit"
              size="sm"
              className="min-h-9 shrink-0 px-3"
              disabled={busy || logoProcessing || requiresReview || !dirty}
              title={
                logoProcessing
                  ? "正在压缩 Logo，完成后即可保存"
                  : "保存配置（Ctrl/Cmd + S）"
              }
            >
              {save.isPending ? (
                <Spinner aria-hidden="true" data-icon="inline-start" />
              ) : (
                <Save aria-hidden="true" data-icon="inline-start" />
              )}
              <span className="truncate">{save.isPending ? "保存中…" : "保存配置"}</span>
            </Button>
          </div>
        )}
      </div>
    </form>
  );
}
