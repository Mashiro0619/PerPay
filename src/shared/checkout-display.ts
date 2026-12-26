import {
  checkoutLogoVersion,
  isCheckoutLogoVersion,
} from "./checkout-logo.ts";
import {
  isCheckoutAssetVersion,
  type CheckoutAssetVersions,
} from "./checkout-asset.ts";
import { checkoutHelpUrl } from "./checkout-help.ts";
import {
  isCheckoutHexColor,
  normalizeCheckoutHexColor,
} from "./checkout-theme-color.ts";
import {
  CHECKOUT_CUSTOM_CSS_MAX_LENGTH,
  normalizeCheckoutCustomCss,
  sanitizeCheckoutCustomCss,
} from "./checkout-custom-css.ts";
import {
  DEFAULT_CHECKOUT_LOCALE,
  isCheckoutLocale,
  type CheckoutLocale,
} from "./checkout-i18n.ts";

export const CHECKOUT_HELP_LABEL_MAX_LENGTH = 24;
export const CHECKOUT_SUBTITLE_MAX_LENGTH = 60;
export const CHECKOUT_PAY_HEADING_MAX_LENGTH = 32;
export const CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH = 24;
export const CHECKOUT_FOOTER_TEXT_MAX_LENGTH = 120;
export const CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH = 30;
export const CHECKOUT_TRUST_BADGE_MAX_LENGTH = 20;
export const CHECKOUT_TRUST_BADGES_MAX_COUNT = 3;
export const CHECKOUT_HIGHLIGHT_MAX_LENGTH = 60;
export const CHECKOUT_HIGHLIGHTS_MAX_COUNT = 5;
export const CHECKOUT_FAQ_QUESTION_MAX_LENGTH = 50;
export const CHECKOUT_FAQ_ANSWER_MAX_LENGTH = 160;
export const CHECKOUT_FAQ_MAX_COUNT = 4;
export const CHECKOUT_CONFIRMED_GUIDE_TITLE_MAX_LENGTH = 40;
export const CHECKOUT_CONFIRMED_GUIDE_BODY_MAX_LENGTH = 160;
export const CHECKOUT_CONFIRMED_GUIDE_CTA_MAX_LENGTH = 24;
export const CHECKOUT_TEXT_MAX_LENGTH = 200;
export const CHECKOUT_TEXT_PATTERN =
  /^[^\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+$/u;
export const CHECKOUT_THEME_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/;

export const CHECKOUT_AUTO_RETURN_MIN_SECONDS = 3;
export const CHECKOUT_AUTO_RETURN_MAX_SECONDS = 30;
export const DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS: number | null = null;
export const CHECKOUT_AUTO_RETURN_PRESETS = [3, 5, 10] as const;

export const CHECKOUT_BG_BLUR_MIN = 0;
export const CHECKOUT_BG_BLUR_MAX = 24;
export const DEFAULT_CHECKOUT_BG_BLUR = 0;

export const CHECKOUT_BG_OVERLAY_MIN = 0;
export const CHECKOUT_BG_OVERLAY_MAX = 80;
export const DEFAULT_CHECKOUT_BG_OVERLAY = 35;

export function isCheckoutAutoReturnSeconds(
  value: unknown,
): value is number | null {
  return (
    value === null ||
    (typeof value === "number" &&
      Number.isSafeInteger(value) &&
      value >= CHECKOUT_AUTO_RETURN_MIN_SECONDS &&
      value <= CHECKOUT_AUTO_RETURN_MAX_SECONDS)
  );
}

export function isCheckoutBgBlur(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= CHECKOUT_BG_BLUR_MIN &&
    value <= CHECKOUT_BG_BLUR_MAX
  );
}

export function isCheckoutBgOverlay(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isSafeInteger(value) &&
    value >= CHECKOUT_BG_OVERLAY_MIN &&
    value <= CHECKOUT_BG_OVERLAY_MAX
  );
}

function oneOf<T extends readonly string[]>(options: T) {
  return (value: unknown): value is T[number] =>
    typeof value === "string" && options.includes(value);
}

export const CHECKOUT_THEME_MODES = ["system", "light", "dark"] as const;
export type CheckoutThemeMode = (typeof CHECKOUT_THEME_MODES)[number];
export const DEFAULT_CHECKOUT_THEME_MODE: CheckoutThemeMode = "system";
export const CHECKOUT_THEME_MODE_LABELS: Readonly<Record<CheckoutThemeMode, string>> =
  Object.freeze({
    system: "跟随买家系统",
    light: "默认浅色",
    dark: "默认深色",
  });
export const isCheckoutThemeMode = oneOf(CHECKOUT_THEME_MODES);

export const CHECKOUT_BRAND_ACCENTS = [
  "default",
  "alipay",
  "emerald",
  "indigo",
  "violet",
  "rose",
  "amber",
] as const;
export type CheckoutBrandAccent = (typeof CHECKOUT_BRAND_ACCENTS)[number];
export const DEFAULT_CHECKOUT_BRAND_ACCENT: CheckoutBrandAccent = "default";

export const CHECKOUT_BRAND_ACCENT_LABELS: Readonly<
  Record<CheckoutBrandAccent, string>
> = Object.freeze({
  default: "默认黑白",
  alipay: "支付宝蓝",
  emerald: "翡翠绿",
  indigo: "靛青",
  violet: "暮紫",
  rose: "玫红",
  amber: "暖琥珀",
});

export const isCheckoutBrandAccent = oneOf(CHECKOUT_BRAND_ACCENTS);

export const CHECKOUT_DESKTOP_LAYOUTS = [
  "split",
  "showcase",
  "terminal",
  "cashier",
  "banner",
  "card",
  "compact",
  "receipt",
] as const;
export type CheckoutDesktopLayout = (typeof CHECKOUT_DESKTOP_LAYOUTS)[number];
export const DEFAULT_CHECKOUT_DESKTOP_LAYOUT: CheckoutDesktopLayout = "split";

export const CHECKOUT_DESKTOP_LAYOUT_LABELS: Readonly<
  Record<CheckoutDesktopLayout, string>
> = Object.freeze({
  split: "全屏分屏",
  showcase: "沉浸展台",
  terminal: "极客终端",
  cashier: "聚焦扫码台",
  banner: "品牌横幅",
  card: "聚焦双栏卡",
  compact: "居中单栏",
  receipt: "精品票据",
});

export const CHECKOUT_DESKTOP_LAYOUT_DESCRIPTIONS: Readonly<
  Record<CheckoutDesktopLayout, string>
> = Object.freeze({
  split: "左右等宽双栏",
  showcase: "左侧品牌，右侧扫码",
  terminal: "细网格与等宽字",
  cashier: "居中扫码，下方订单",
  banner: "横幅下方分双栏",
  card: "左右双栏卡片",
  compact: "居中单栏",
  receipt: "锯齿边缘，虚线分隔",
});

export const isCheckoutDesktopLayout = oneOf(CHECKOUT_DESKTOP_LAYOUTS);

export const CHECKOUT_SURFACE_STYLES = [
  "clean",
  "tinted",
  "gradient",
  "mesh",
  "grid",
  "dots",
] as const;
export type CheckoutSurfaceStyle = (typeof CHECKOUT_SURFACE_STYLES)[number];
export const DEFAULT_CHECKOUT_SURFACE_STYLE: CheckoutSurfaceStyle = "clean";
export const CHECKOUT_SURFACE_STYLE_LABELS: Readonly<Record<CheckoutSurfaceStyle, string>> =
  Object.freeze({
    clean: "纯净底色",
    tinted: "主题柔光",
    gradient: "品牌渐变",
    mesh: "极光网格",
    grid: "细网格纹",
    dots: "纸感波点",
  });
export const isCheckoutSurfaceStyle = oneOf(CHECKOUT_SURFACE_STYLES);

export const CHECKOUT_CARD_STYLES = ["elevated", "bordered", "glass", "flat"] as const;
export type CheckoutCardStyle = (typeof CHECKOUT_CARD_STYLES)[number];
export const DEFAULT_CHECKOUT_CARD_STYLE: CheckoutCardStyle = "elevated";
export const CHECKOUT_CARD_STYLE_LABELS: Readonly<Record<CheckoutCardStyle, string>> =
  Object.freeze({
    elevated: "柔和阴影",
    bordered: "清晰描边",
    glass: "毛玻璃",
    flat: "扁平极简",
  });
export const isCheckoutCardStyle = oneOf(CHECKOUT_CARD_STYLES);

export const CHECKOUT_CORNER_STYLES = ["sharp", "rounded", "soft"] as const;
export type CheckoutCornerStyle = (typeof CHECKOUT_CORNER_STYLES)[number];
export const DEFAULT_CHECKOUT_CORNER_STYLE: CheckoutCornerStyle = "rounded";
export const isCheckoutCornerStyle = oneOf(CHECKOUT_CORNER_STYLES);

export const CHECKOUT_FONT_STYLES = ["sans", "serif", "mono"] as const;
export type CheckoutFontStyle = (typeof CHECKOUT_FONT_STYLES)[number];
export const DEFAULT_CHECKOUT_FONT_STYLE: CheckoutFontStyle = "sans";
export const isCheckoutFontStyle = oneOf(CHECKOUT_FONT_STYLES);

export const CHECKOUT_BUTTON_STYLES = ["solid", "gradient", "soft", "outline"] as const;
export type CheckoutButtonStyle = (typeof CHECKOUT_BUTTON_STYLES)[number];
export const DEFAULT_CHECKOUT_BUTTON_STYLE: CheckoutButtonStyle = "solid";
export const CHECKOUT_BUTTON_STYLE_LABELS: Readonly<Record<CheckoutButtonStyle, string>> =
  Object.freeze({
    solid: "经典实色",
    gradient: "品牌渐变",
    soft: "轻透柔色",
    outline: "线性描边",
  });
export const isCheckoutButtonStyle = oneOf(CHECKOUT_BUTTON_STYLES);

export const CHECKOUT_LOGO_SHAPES = ["rounded", "circle", "wide"] as const;
export type CheckoutLogoShape = (typeof CHECKOUT_LOGO_SHAPES)[number];
export const DEFAULT_CHECKOUT_LOGO_SHAPE: CheckoutLogoShape = "rounded";
export const CHECKOUT_LOGO_SHAPE_LABELS: Readonly<Record<CheckoutLogoShape, string>> =
  Object.freeze({
    rounded: "圆角方标",
    circle: "正圆徽章",
    wide: "横版商标",
  });
export const isCheckoutLogoShape = oneOf(CHECKOUT_LOGO_SHAPES);

export const CHECKOUT_QR_DOT_STYLES = ["square", "rounded"] as const;
export type CheckoutQrDotStyle = (typeof CHECKOUT_QR_DOT_STYLES)[number];
export const DEFAULT_CHECKOUT_QR_DOT_STYLE: CheckoutQrDotStyle = "square";
export const CHECKOUT_QR_DOT_STYLE_LABELS: Readonly<Record<CheckoutQrDotStyle, string>> =
  Object.freeze({
    square: "方点",
    rounded: "圆点",
  });
export const isCheckoutQrDotStyle = oneOf(CHECKOUT_QR_DOT_STYLES);

export const CHECKOUT_QR_CENTER_BADGES = ["none", "alipay", "logo"] as const;
export type CheckoutQrCenterBadge = (typeof CHECKOUT_QR_CENTER_BADGES)[number];
export const DEFAULT_CHECKOUT_QR_CENTER_BADGE: CheckoutQrCenterBadge = "none";
export const CHECKOUT_QR_CENTER_BADGE_LABELS: Readonly<Record<CheckoutQrCenterBadge, string>> =
  Object.freeze({
    none: "无图标",
    alipay: "支付宝",
    logo: "商户 Logo",
  });
export const isCheckoutQrCenterBadge = oneOf(CHECKOUT_QR_CENTER_BADGES);

export const CHECKOUT_QR_FRAME_STYLES = ["minimal", "accent", "standee"] as const;
export type CheckoutQrFrameStyle = (typeof CHECKOUT_QR_FRAME_STYLES)[number];
export const DEFAULT_CHECKOUT_QR_FRAME_STYLE: CheckoutQrFrameStyle = "minimal";
export const CHECKOUT_QR_FRAME_STYLE_LABELS: Readonly<Record<CheckoutQrFrameStyle, string>> =
  Object.freeze({
    minimal: "白框",
    accent: "描边",
    standee: "立牌",
  });
export const isCheckoutQrFrameStyle = oneOf(CHECKOUT_QR_FRAME_STYLES);

export const CHECKOUT_BANNER_HEIGHTS = ["sm", "md", "lg"] as const;
export type CheckoutBannerHeight = (typeof CHECKOUT_BANNER_HEIGHTS)[number];
export const DEFAULT_CHECKOUT_BANNER_HEIGHT: CheckoutBannerHeight = "md";
export const CHECKOUT_BANNER_HEIGHT_LABELS: Readonly<Record<CheckoutBannerHeight, string>> =
  Object.freeze({
    sm: "紧凑 (112px)",
    md: "标准 (156px)",
    lg: "大气 (212px)",
  });
export const isCheckoutBannerHeight = oneOf(CHECKOUT_BANNER_HEIGHTS);

export const CHECKOUT_BANNER_ALIGNS = ["left", "center"] as const;
export type CheckoutBannerAlign = (typeof CHECKOUT_BANNER_ALIGNS)[number];
export const DEFAULT_CHECKOUT_BANNER_ALIGN: CheckoutBannerAlign = "left";
export const CHECKOUT_BANNER_ALIGN_LABELS: Readonly<Record<CheckoutBannerAlign, string>> =
  Object.freeze({
    left: "左对齐",
    center: "居中展示",
  });
export const isCheckoutBannerAlign = oneOf(CHECKOUT_BANNER_ALIGNS);

export const CHECKOUT_QR_SIZES = ["sm", "md", "lg"] as const;
export type CheckoutQrSize = (typeof CHECKOUT_QR_SIZES)[number];
export const DEFAULT_CHECKOUT_QR_SIZE: CheckoutQrSize = "md";
export const CHECKOUT_QR_SIZE_LABELS: Readonly<Record<CheckoutQrSize, string>> =
  Object.freeze({
    sm: "小码",
    md: "中码",
    lg: "大码",
  });
export const isCheckoutQrSize = oneOf(CHECKOUT_QR_SIZES);

export const CHECKOUT_DENSITIES = ["compact", "comfortable", "spacious"] as const;
export type CheckoutDensity = (typeof CHECKOUT_DENSITIES)[number];
export const DEFAULT_CHECKOUT_DENSITY: CheckoutDensity = "comfortable";
export const CHECKOUT_DENSITY_LABELS: Readonly<Record<CheckoutDensity, string>> =
  Object.freeze({
    compact: "紧凑",
    comfortable: "舒适",
    spacious: "宽松",
  });
export const isCheckoutDensity = oneOf(CHECKOUT_DENSITIES);

export const CHECKOUT_CARD_WIDTHS = ["narrow", "standard", "wide"] as const;
export type CheckoutCardWidth = (typeof CHECKOUT_CARD_WIDTHS)[number];
export const DEFAULT_CHECKOUT_CARD_WIDTH: CheckoutCardWidth = "standard";
export const CHECKOUT_CARD_WIDTH_LABELS: Readonly<Record<CheckoutCardWidth, string>> =
  Object.freeze({
    narrow: "收窄",
    standard: "标准",
    wide: "宽屏",
  });
export const isCheckoutCardWidth = oneOf(CHECKOUT_CARD_WIDTHS);

export const CHECKOUT_AMOUNT_EMPHASES = ["standard", "hero"] as const;
export type CheckoutAmountEmphasis = (typeof CHECKOUT_AMOUNT_EMPHASES)[number];
export const DEFAULT_CHECKOUT_AMOUNT_EMPHASIS: CheckoutAmountEmphasis = "standard";
export const CHECKOUT_AMOUNT_EMPHASIS_LABELS: Readonly<Record<CheckoutAmountEmphasis, string>> =
  Object.freeze({
    standard: "常规克制",
    hero: "视觉焦点",
  });
export const isCheckoutAmountEmphasis = oneOf(CHECKOUT_AMOUNT_EMPHASES);

export const CHECKOUT_NOTICE_TONES = ["info", "warning", "danger", "success"] as const;
export type CheckoutNoticeTone = (typeof CHECKOUT_NOTICE_TONES)[number];
export const DEFAULT_CHECKOUT_NOTICE_TONE: CheckoutNoticeTone = "info";
export const CHECKOUT_NOTICE_TONE_LABELS: Readonly<Record<CheckoutNoticeTone, string>> =
  Object.freeze({
    info: "普通提示",
    warning: "重要提醒",
    danger: "防骗警告",
    success: "优惠",
  });
export const isCheckoutNoticeTone = oneOf(CHECKOUT_NOTICE_TONES);

export const CHECKOUT_SUMMARY_BLOCKS = [
  "notice",
  "order_meta",
  "breakdown",
  "highlights",
  "trust_badges",
  "faq",
] as const;
export type CheckoutSummaryBlock = (typeof CHECKOUT_SUMMARY_BLOCKS)[number];
export const DEFAULT_CHECKOUT_SUMMARY_BLOCKS: readonly CheckoutSummaryBlock[] =
  Object.freeze([...CHECKOUT_SUMMARY_BLOCKS]);
export const CHECKOUT_SUMMARY_BLOCK_LABELS: Readonly<Record<CheckoutSummaryBlock, string>> =
  Object.freeze({
    notice: "顶部公告条",
    order_meta: "商品与订单号",
    breakdown: "金额构成明细",
    highlights: "权益/购买须知",
    trust_badges: "信任保障标签",
    faq: "折叠常见问题",
  });

export const CHECKOUT_PAYMENT_BLOCKS = [
  "header",
  "amount",
  "qr",
  "instructions",
  "actions",
] as const;
export type CheckoutPaymentBlock = (typeof CHECKOUT_PAYMENT_BLOCKS)[number];
export const DEFAULT_CHECKOUT_PAYMENT_BLOCKS: readonly CheckoutPaymentBlock[] =
  Object.freeze([...CHECKOUT_PAYMENT_BLOCKS]);
export const CHECKOUT_PAYMENT_BLOCK_LABELS: Readonly<Record<CheckoutPaymentBlock, string>> =
  Object.freeze({
    header: "状态与倒计时",
    amount: "应付金额区",
    qr: "付款二维码区",
    instructions: "扫码指引说明",
    actions: "底部操作按钮",
  });

export function normalizeCheckoutBlockOrder<T extends string>(
  value: unknown,
  allowed: readonly T[],
): readonly T[] | undefined {
  if (!Array.isArray(value)) return undefined;
  // The two block lists contain at most six entries, including missing defaults.
  const ordered: T[] = [];
  for (const item of value) {
    if (typeof item !== "string") return undefined;
    const block = item as T;
    if (!allowed.includes(block) || ordered.includes(block)) return undefined;
    ordered.push(block);
  }
  if (ordered.length < allowed.length) {
    for (const block of allowed) {
      if (!ordered.includes(block)) ordered.push(block);
    }
  }
  return ordered;
}

export interface CheckoutFaqItem {
  q: string;
  a: string;
}

export interface CheckoutConfirmedGuide {
  title: string;
  body: string | null;
  cta_label: string | null;
  cta_url: string | null;
}

export const DEFAULT_CHECKOUT_HELP_LABEL = "商家帮助" as const;

export interface SiteCheckoutDisplayDefaults {
  readonly checkout_theme_id: string | null;
  readonly checkout_theme_mode: CheckoutThemeMode;
  readonly checkout_desktop_layout: CheckoutDesktopLayout;
  readonly checkout_split_reverse: boolean;
  readonly checkout_brand_accent: CheckoutBrandAccent;
  readonly checkout_brand_color: string | null;
  readonly checkout_brand_secondary_color: string | null;
  readonly checkout_bg_color_light: string | null;
  readonly checkout_bg_color_dark: string | null;
  readonly checkout_surface_style: CheckoutSurfaceStyle;
  readonly checkout_card_style: CheckoutCardStyle;
  readonly checkout_card_width: CheckoutCardWidth;
  readonly checkout_density: CheckoutDensity;
  readonly checkout_corner_style: CheckoutCornerStyle;
  readonly checkout_font_style: CheckoutFontStyle;
  readonly checkout_amount_emphasis: CheckoutAmountEmphasis;
  readonly checkout_button_style: CheckoutButtonStyle;
  readonly checkout_button_pill: boolean;
  readonly checkout_logo_png_base64: string | null;
  readonly checkout_logo_shape: CheckoutLogoShape;
  readonly checkout_qr_dot_style: CheckoutQrDotStyle;
  readonly checkout_qr_center_badge: CheckoutQrCenterBadge;
  readonly checkout_qr_frame_style: CheckoutQrFrameStyle;
  readonly checkout_qr_fg_color: string | null;
  readonly checkout_qr_size: CheckoutQrSize;
  readonly checkout_bg_blur: number;
  readonly checkout_bg_overlay: number;
  readonly checkout_banner_height: CheckoutBannerHeight;
  readonly checkout_banner_align: CheckoutBannerAlign;
  readonly checkout_custom_css: string | null;
  readonly checkout_support_qr_label: string | null;
  readonly checkout_locale: CheckoutLocale;
  readonly checkout_show_locale_toggle: boolean;
  readonly checkout_auto_return_seconds: number | null;
  readonly checkout_subtitle: string | null;
  readonly checkout_help_label: string | null;
  readonly checkout_show_brand: boolean;
  readonly checkout_show_merchant_order_no: boolean;
  readonly checkout_show_countdown: boolean;
  readonly checkout_show_amount_adjustment: boolean;
  readonly checkout_show_alipay_launch: boolean;
  readonly checkout_show_theme_toggle: boolean;
  readonly checkout_show_payment_instructions: boolean;
  readonly checkout_show_expired_detail: boolean;
  readonly checkout_show_disputed_detail: boolean;
  readonly checkout_show_closed_detail: boolean;
  readonly checkout_payment_instructions: string | null;
  readonly checkout_adjustment_hint: string | null;
  readonly checkout_notice: string | null;
  readonly checkout_notice_tone: CheckoutNoticeTone;
  readonly checkout_trust_badges: string[];
  readonly checkout_pay_heading: string | null;
  readonly checkout_query_button_label: string | null;
  readonly checkout_footer_text: string | null;
  readonly checkout_highlights: string[];
  readonly checkout_faq: CheckoutFaqItem[];
  readonly checkout_confirmed_guide: CheckoutConfirmedGuide | null;
  readonly checkout_summary_blocks: CheckoutSummaryBlock[];
  readonly checkout_payment_blocks: CheckoutPaymentBlock[];
  readonly checkout_confirmed_detail: string | null;
  readonly checkout_expired_detail: string | null;
  readonly checkout_disputed_detail: string | null;
  readonly checkout_closed_detail: string | null;
}

export const DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS: SiteCheckoutDisplayDefaults =
  Object.freeze({
    checkout_theme_id: null,
    checkout_theme_mode: DEFAULT_CHECKOUT_THEME_MODE,
    checkout_desktop_layout: DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
    checkout_split_reverse: false,
    checkout_brand_accent: DEFAULT_CHECKOUT_BRAND_ACCENT,
    checkout_brand_color: null,
    checkout_brand_secondary_color: null,
    checkout_bg_color_light: null,
    checkout_bg_color_dark: null,
    checkout_surface_style: DEFAULT_CHECKOUT_SURFACE_STYLE,
    checkout_card_style: DEFAULT_CHECKOUT_CARD_STYLE,
    checkout_card_width: DEFAULT_CHECKOUT_CARD_WIDTH,
    checkout_density: DEFAULT_CHECKOUT_DENSITY,
    checkout_corner_style: DEFAULT_CHECKOUT_CORNER_STYLE,
    checkout_font_style: DEFAULT_CHECKOUT_FONT_STYLE,
    checkout_amount_emphasis: DEFAULT_CHECKOUT_AMOUNT_EMPHASIS,
    checkout_button_style: DEFAULT_CHECKOUT_BUTTON_STYLE,
    checkout_button_pill: false,
    checkout_logo_png_base64: null,
    checkout_logo_shape: DEFAULT_CHECKOUT_LOGO_SHAPE,
    checkout_qr_dot_style: DEFAULT_CHECKOUT_QR_DOT_STYLE,
    checkout_qr_center_badge: DEFAULT_CHECKOUT_QR_CENTER_BADGE,
    checkout_qr_frame_style: DEFAULT_CHECKOUT_QR_FRAME_STYLE,
    checkout_qr_fg_color: null,
    checkout_qr_size: DEFAULT_CHECKOUT_QR_SIZE,
    checkout_bg_blur: DEFAULT_CHECKOUT_BG_BLUR,
    checkout_bg_overlay: DEFAULT_CHECKOUT_BG_OVERLAY,
    checkout_banner_height: DEFAULT_CHECKOUT_BANNER_HEIGHT,
    checkout_banner_align: DEFAULT_CHECKOUT_BANNER_ALIGN,
    checkout_custom_css: null,
    checkout_support_qr_label: null,
    checkout_locale: DEFAULT_CHECKOUT_LOCALE,
    checkout_show_locale_toggle: false,
    checkout_auto_return_seconds: DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS,
    checkout_subtitle: null,
    checkout_help_label: null,
    checkout_show_brand: true,
    checkout_show_merchant_order_no: true,
    checkout_show_countdown: true,
    checkout_show_amount_adjustment: true,
    checkout_show_alipay_launch: true,
    checkout_show_theme_toggle: false,
    checkout_show_payment_instructions: true,
    checkout_show_expired_detail: true,
    checkout_show_disputed_detail: true,
    checkout_show_closed_detail: true,
    checkout_payment_instructions: null,
    checkout_adjustment_hint: null,
    checkout_notice: null,
    checkout_notice_tone: DEFAULT_CHECKOUT_NOTICE_TONE,
    checkout_trust_badges: [],
    checkout_pay_heading: null,
    checkout_query_button_label: null,
    checkout_footer_text: null,
    checkout_highlights: [],
    checkout_faq: [],
    checkout_confirmed_guide: null,
    checkout_summary_blocks: [...DEFAULT_CHECKOUT_SUMMARY_BLOCKS],
    checkout_payment_blocks: [...DEFAULT_CHECKOUT_PAYMENT_BLOCKS],
    checkout_confirmed_detail: null,
    checkout_expired_detail: null,
    checkout_disputed_detail: null,
    checkout_closed_detail: null,
  });

export interface SiteCheckoutDisplay extends SiteCheckoutDisplayDefaults {
  readonly checkout_name: string;
  readonly checkout_help_url: string | null;
  readonly checkout_show_product_name: boolean;
}

/** Only visual settings cross site boundaries, including when reading older themes. */
export const CHECKOUT_THEME_FIELD_LABELS = {
  checkout_theme_mode: "默认明暗主题",
  checkout_desktop_layout: "页面版式",
  checkout_split_reverse: "分屏左右互换",
  checkout_brand_accent: "预设主题色",
  checkout_brand_color: "自定义品牌主色",
  checkout_brand_secondary_color: "自定义渐变副色",
  checkout_bg_color_light: "自定义浅色底色",
  checkout_bg_color_dark: "自定义深色底色",
  checkout_surface_style: "背景氛围",
  checkout_card_style: "卡片质感",
  checkout_card_width: "容器宽度",
  checkout_density: "留白密度",
  checkout_corner_style: "圆角风格",
  checkout_font_style: "字体风格",
  checkout_amount_emphasis: "金额强调风格",
  checkout_button_style: "按钮风格",
  checkout_button_pill: "胶囊按钮",
  checkout_logo_shape: "Logo 形状",
  checkout_qr_dot_style: "二维码码点",
  checkout_qr_center_badge: "二维码中心角标",
  checkout_qr_frame_style: "二维码外框",
  checkout_qr_fg_color: "二维码前景色",
  checkout_qr_size: "二维码尺寸",
  checkout_banner_height: "横幅高度",
  checkout_banner_align: "横幅对齐",
  checkout_bg_blur: "背景模糊",
  checkout_bg_overlay: "背景遮罩",
  checkout_custom_css: "自定义 CSS",
  checkout_summary_blocks: "订单区排序",
  checkout_payment_blocks: "付款区排序",
} as const satisfies Partial<Record<keyof SiteCheckoutDisplayDefaults, string>>;

export type CheckoutThemeConfig = Pick<
  SiteCheckoutDisplayDefaults,
  keyof typeof CHECKOUT_THEME_FIELD_LABELS
>;

export function extractCheckoutThemeConfig(display: SiteCheckoutDisplay): CheckoutThemeConfig;
export function extractCheckoutThemeConfig(display: Partial<CheckoutThemeConfig>): Partial<CheckoutThemeConfig>;
export function extractCheckoutThemeConfig(
  display: Partial<CheckoutThemeConfig>,
): Partial<CheckoutThemeConfig> {
  return Object.fromEntries(
    Object.entries(display).filter(([key]) => Object.hasOwn(CHECKOUT_THEME_FIELD_LABELS, key)),
  );
}

export function applyCheckoutThemeConfigToDisplay(
  current: SiteCheckoutDisplay,
  themeConfig: Partial<CheckoutThemeConfig>,
  themeId: string | null = current.checkout_theme_id,
): SiteCheckoutDisplay {
  return {
    ...current,
    ...extractCheckoutThemeConfig(themeConfig),
    checkout_theme_id: themeId,
  };
}

export interface PublicCheckoutDisplay {
  readonly theme_mode?: CheckoutThemeMode;
  readonly desktop_layout?: CheckoutDesktopLayout;
  readonly split_reverse?: boolean;
  readonly brand_accent?: CheckoutBrandAccent;
  readonly brand_color?: string | null;
  readonly brand_secondary_color?: string | null;
  readonly bg_color_light?: string | null;
  readonly bg_color_dark?: string | null;
  readonly surface_style?: CheckoutSurfaceStyle;
  readonly card_style?: CheckoutCardStyle;
  readonly card_width?: CheckoutCardWidth;
  readonly density?: CheckoutDensity;
  readonly corner_style?: CheckoutCornerStyle;
  readonly font_style?: CheckoutFontStyle;
  readonly amount_emphasis?: CheckoutAmountEmphasis;
  readonly button_style?: CheckoutButtonStyle;
  readonly button_pill?: boolean;
  readonly logo_version?: string | null;
  readonly logo_shape?: CheckoutLogoShape;
  readonly qr_dot_style?: CheckoutQrDotStyle;
  readonly qr_center_badge?: CheckoutQrCenterBadge;
  readonly qr_frame_style?: CheckoutQrFrameStyle;
  readonly qr_fg_color?: string | null;
  readonly qr_size?: CheckoutQrSize;
  readonly bg_blur?: number;
  readonly bg_overlay?: number;
  readonly banner_height?: CheckoutBannerHeight;
  readonly banner_align?: CheckoutBannerAlign;
  readonly custom_css?: string | null;
  readonly banner_version?: string | null;
  readonly background_version?: string | null;
  readonly support_qr_version?: string | null;
  readonly support_qr_label?: string | null;
  readonly locale?: CheckoutLocale;
  readonly show_locale_toggle?: boolean;
  readonly auto_return_seconds?: number | null;
  readonly name: string;
  readonly subtitle?: string | null;
  readonly help_url: string | null;
  readonly help_label?: string | null;
  readonly show_brand?: boolean;
  readonly show_product_name: boolean;
  readonly show_merchant_order_no?: boolean;
  readonly show_countdown?: boolean;
  readonly show_amount_adjustment?: boolean;
  readonly show_alipay_launch?: boolean;
  readonly show_theme_toggle?: boolean;
  readonly show_payment_instructions?: boolean;
  readonly show_expired_detail?: boolean;
  readonly show_disputed_detail?: boolean;
  readonly show_closed_detail?: boolean;
  readonly payment_instructions?: string | null;
  readonly adjustment_hint?: string | null;
  readonly notice?: string | null;
  readonly notice_tone?: CheckoutNoticeTone;
  readonly trust_badges?: readonly string[];
  readonly pay_heading?: string | null;
  readonly query_button_label?: string | null;
  readonly footer_text?: string | null;
  readonly highlights?: readonly string[];
  readonly faq?: readonly CheckoutFaqItem[];
  readonly confirmed_guide?: CheckoutConfirmedGuide | null;
  readonly summary_blocks?: readonly CheckoutSummaryBlock[];
  readonly payment_blocks?: readonly CheckoutPaymentBlock[];
  readonly confirmed_detail?: string | null;
  readonly expired_detail?: string | null;
  readonly disputed_detail?: string | null;
  readonly closed_detail?: string | null;
}

export interface ResolvedCheckoutDisplay extends Required<PublicCheckoutDisplay> {
  readonly help_label: string;
  readonly has_custom_help_label: boolean;
}

export function normalizeCheckoutOptionalText(
  value: unknown,
  maxLength = CHECKOUT_TEXT_MAX_LENGTH,
): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (Array.from(trimmed).length > maxLength) return undefined;
  if (!CHECKOUT_TEXT_PATTERN.test(trimmed)) return undefined;
  return trimmed;
}

export function normalizeCheckoutStringList(
  value: unknown,
  maxCount: number,
  maxItemLength: number,
): readonly string[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: string[] = [];
  for (const item of value) {
    if (typeof item !== "string") return undefined;
    const trimmed = item.trim();
    if (!trimmed) continue;
    if (Array.from(trimmed).length > maxItemLength) return undefined;
    if (!CHECKOUT_TEXT_PATTERN.test(trimmed)) return undefined;
    result.push(trimmed);
  }
  if (result.length > maxCount) return undefined;
  return result;
}

export function normalizeCheckoutFaqList(
  value: unknown,
): readonly CheckoutFaqItem[] | undefined {
  if (!Array.isArray(value)) return undefined;
  const result: CheckoutFaqItem[] = [];
  for (const item of value) {
    if (!item || typeof item !== "object") return undefined;
    const rec = item as Record<string, unknown>;
    const q = normalizeCheckoutOptionalText(rec.q, CHECKOUT_FAQ_QUESTION_MAX_LENGTH);
    const a = normalizeCheckoutOptionalText(rec.a, CHECKOUT_FAQ_ANSWER_MAX_LENGTH);
    if (q === undefined || a === undefined) return undefined;
    if (q === null && a === null) continue;
    if (q === null || a === null) return undefined;
    result.push({ q, a });
  }
  if (result.length > CHECKOUT_FAQ_MAX_COUNT) return undefined;
  return result;
}

export function normalizeCheckoutConfirmedGuide(
  value: unknown,
): CheckoutConfirmedGuide | null | undefined {
  if (value === null) return null;
  if (!value || typeof value !== "object") return undefined;
  const rec = value as Record<string, unknown>;
  const title = normalizeCheckoutOptionalText(
    rec.title,
    CHECKOUT_CONFIRMED_GUIDE_TITLE_MAX_LENGTH,
  );
  const body =
    rec.body === undefined
      ? null
      : normalizeCheckoutOptionalText(rec.body, CHECKOUT_CONFIRMED_GUIDE_BODY_MAX_LENGTH);
  const ctaLabel =
    rec.cta_label === undefined
      ? null
      : normalizeCheckoutOptionalText(rec.cta_label, CHECKOUT_CONFIRMED_GUIDE_CTA_MAX_LENGTH);
  if (title === undefined || body === undefined || ctaLabel === undefined) {
    return undefined;
  }
  let ctaUrl: string | null = null;
  if (rec.cta_url !== undefined && rec.cta_url !== null && rec.cta_url !== "") {
    if (typeof rec.cta_url !== "string") return undefined;
    const parsedUrl = checkoutHelpUrl(rec.cta_url);
    if (!parsedUrl) return undefined;
    ctaUrl = parsedUrl;
  }
  if (!title) {
    if (!body && !ctaLabel && !ctaUrl) return null;
    return undefined;
  }
  return {
    title,
    body,
    cta_label: ctaLabel,
    cta_url: ctaUrl,
  };
}

export function formatCheckoutTemplate(
  template: string,
  variables: { readonly amount?: string; readonly offset?: string },
): string {
  let result = template;
  if (variables.amount !== undefined) {
    result = result.replaceAll("{amount}", variables.amount);
  }
  if (variables.offset !== undefined) {
    // Existing templates often include a literal plus before the placeholder.
    if (variables.offset.startsWith("-")) result = result.replace(/\+\s*\{offset\}/gu, "{offset}");
    result = result.replaceAll("{offset}", variables.offset);
  }
  return result;
}

function invalidDisplay(): never {
  throw new TypeError("checkout display response is invalid");
}

function optionalText(value: unknown, maxLength = CHECKOUT_TEXT_MAX_LENGTH) {
  if (value === undefined) return null;
  const text = normalizeCheckoutOptionalText(value, maxLength);
  return text === undefined ? invalidDisplay() : text;
}

function optionalBoolean(value: unknown, fallback = true): boolean {
  if (value === undefined) return fallback;
  return typeof value === "boolean" ? value : invalidDisplay();
}

type DisplaySource =
  | { response: Record<string, unknown> }
  | { render: Partial<PublicCheckoutDisplay> };

// A missing field can use its default. A present but invalid field must fail
// response parsing, while the renderer can fall back for older saved settings.
function displayFields(
  source: DisplaySource,
  identity: Pick<PublicCheckoutDisplay, "name" | "help_url" | "show_product_name">,
): Required<PublicCheckoutDisplay> {
  const strict = "response" in source;
  const render = strict ? undefined : source.render;
  const item = strict ? source.response : source.render;

  function normalized<T>(value: unknown, result: T | undefined, fallback: T): T {
    if (result !== undefined) return result;
    if (strict && value !== undefined) invalidDisplay();
    return fallback;
  }

  function checked<T>(value: unknown, guard: (value: unknown) => value is T, fallback: T): T {
    if (value === undefined) return fallback;
    if (guard(value)) return value;
    return strict ? invalidDisplay() : fallback;
  }

  function color(value: unknown) {
    return normalized(value, normalizeCheckoutHexColor(value), null);
  }

  const css = item.custom_css;
  if (strict && css !== null && css !== undefined && typeof css !== "string") invalidDisplay();
  const badges = normalizeCheckoutStringList(
    item.trust_badges, CHECKOUT_TRUST_BADGES_MAX_COUNT, CHECKOUT_TRUST_BADGE_MAX_LENGTH,
  );
  const highlights = normalizeCheckoutStringList(
    item.highlights, CHECKOUT_HIGHLIGHTS_MAX_COUNT, CHECKOUT_HIGHLIGHT_MAX_LENGTH,
  );
  return {
    theme_mode: checked(item.theme_mode, isCheckoutThemeMode, DEFAULT_CHECKOUT_THEME_MODE),
    desktop_layout: checked(
      item.desktop_layout,
      isCheckoutDesktopLayout,
      DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
    ),
    split_reverse: render ? render.split_reverse ?? false : optionalBoolean(item.split_reverse, false),
    brand_accent: checked(item.brand_accent, isCheckoutBrandAccent, DEFAULT_CHECKOUT_BRAND_ACCENT),
    brand_color: color(item.brand_color),
    brand_secondary_color: color(item.brand_secondary_color),
    bg_color_light: color(item.bg_color_light),
    bg_color_dark: color(item.bg_color_dark),
    surface_style: checked(item.surface_style, isCheckoutSurfaceStyle, DEFAULT_CHECKOUT_SURFACE_STYLE),
    card_style: checked(item.card_style, isCheckoutCardStyle, DEFAULT_CHECKOUT_CARD_STYLE),
    card_width: checked(item.card_width, isCheckoutCardWidth, DEFAULT_CHECKOUT_CARD_WIDTH),
    density: checked(item.density, isCheckoutDensity, DEFAULT_CHECKOUT_DENSITY),
    corner_style: checked(item.corner_style, isCheckoutCornerStyle, DEFAULT_CHECKOUT_CORNER_STYLE),
    font_style: checked(item.font_style, isCheckoutFontStyle, DEFAULT_CHECKOUT_FONT_STYLE),
    amount_emphasis: checked(
      item.amount_emphasis,
      isCheckoutAmountEmphasis,
      DEFAULT_CHECKOUT_AMOUNT_EMPHASIS,
    ),
    button_style: checked(item.button_style, isCheckoutButtonStyle, DEFAULT_CHECKOUT_BUTTON_STYLE),
    button_pill: render ? render.button_pill ?? false : optionalBoolean(item.button_pill, false),
    logo_version: checked(item.logo_version, isCheckoutLogoVersion, null),
    logo_shape: checked(item.logo_shape, isCheckoutLogoShape, DEFAULT_CHECKOUT_LOGO_SHAPE),
    qr_dot_style: checked(item.qr_dot_style, isCheckoutQrDotStyle, DEFAULT_CHECKOUT_QR_DOT_STYLE),
    qr_center_badge: checked(
      item.qr_center_badge,
      isCheckoutQrCenterBadge,
      DEFAULT_CHECKOUT_QR_CENTER_BADGE,
    ),
    qr_frame_style: checked(item.qr_frame_style, isCheckoutQrFrameStyle, DEFAULT_CHECKOUT_QR_FRAME_STYLE),
    qr_fg_color: color(item.qr_fg_color),
    qr_size: checked(item.qr_size, isCheckoutQrSize, DEFAULT_CHECKOUT_QR_SIZE),
    bg_blur: checked(item.bg_blur, isCheckoutBgBlur, DEFAULT_CHECKOUT_BG_BLUR),
    bg_overlay: checked(item.bg_overlay, isCheckoutBgOverlay, DEFAULT_CHECKOUT_BG_OVERLAY),
    banner_height: checked(item.banner_height, isCheckoutBannerHeight, DEFAULT_CHECKOUT_BANNER_HEIGHT),
    banner_align: checked(item.banner_align, isCheckoutBannerAlign, DEFAULT_CHECKOUT_BANNER_ALIGN),
    custom_css: normalizeCheckoutCustomCss(css) ?? null,
    banner_version: checked(item.banner_version, isCheckoutAssetVersion, null),
    background_version: checked(item.background_version, isCheckoutAssetVersion, null),
    support_qr_version: checked(item.support_qr_version, isCheckoutAssetVersion, null),
    support_qr_label: render
      ? render.support_qr_label ?? null
      : optionalText(item.support_qr_label, CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH),
    locale: checked(item.locale, isCheckoutLocale, DEFAULT_CHECKOUT_LOCALE),
    show_locale_toggle: render
      ? render.show_locale_toggle ?? false
      : optionalBoolean(item.show_locale_toggle, false),
    auto_return_seconds: checked(
      item.auto_return_seconds,
      isCheckoutAutoReturnSeconds,
      DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS,
    ),
    name: identity.name,
    subtitle: render
      ? render.subtitle ?? null
      : optionalText(item.subtitle, CHECKOUT_SUBTITLE_MAX_LENGTH),
    help_url: identity.help_url,
    help_label: render
      ? render.help_label ?? null
      : optionalText(item.help_label, CHECKOUT_HELP_LABEL_MAX_LENGTH),
    show_brand: render ? render.show_brand ?? true : optionalBoolean(item.show_brand),
    show_product_name: identity.show_product_name,
    show_merchant_order_no: render
      ? render.show_merchant_order_no ?? true
      : optionalBoolean(item.show_merchant_order_no),
    // Historic visibility flags can suppress custom copy, never mandatory payment guidance.
    show_countdown: !strict || optionalBoolean(item.show_countdown),
    show_amount_adjustment: !strict || optionalBoolean(item.show_amount_adjustment),
    show_alipay_launch: render
      ? render.show_alipay_launch ?? true
      : optionalBoolean(item.show_alipay_launch),
    show_theme_toggle: render
      ? render.show_theme_toggle ?? false
      : optionalBoolean(item.show_theme_toggle, false),
    show_payment_instructions: !strict || optionalBoolean(item.show_payment_instructions),
    show_expired_detail: render
      ? render.show_expired_detail ?? true
      : optionalBoolean(item.show_expired_detail),
    show_disputed_detail: render
      ? render.show_disputed_detail ?? true
      : optionalBoolean(item.show_disputed_detail),
    show_closed_detail: render
      ? render.show_closed_detail ?? true
      : optionalBoolean(item.show_closed_detail),
    payment_instructions: render
      ? render.show_payment_instructions === false ? null : render.payment_instructions ?? null
      : optionalText(item.payment_instructions),
    adjustment_hint: render
      ? render.show_amount_adjustment === false ? null : render.adjustment_hint ?? null
      : optionalText(item.adjustment_hint),
    notice: render ? render.notice ?? null : optionalText(item.notice),
    notice_tone: checked(item.notice_tone, isCheckoutNoticeTone, DEFAULT_CHECKOUT_NOTICE_TONE),
    trust_badges: normalized(item.trust_badges, badges, []),
    pay_heading: render
      ? render.pay_heading ?? null
      : optionalText(item.pay_heading, CHECKOUT_PAY_HEADING_MAX_LENGTH),
    query_button_label: render
      ? render.query_button_label ?? null
      : optionalText(item.query_button_label, CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH),
    footer_text: render
      ? render.footer_text ?? null
      : optionalText(item.footer_text, CHECKOUT_FOOTER_TEXT_MAX_LENGTH),
    highlights: normalized(item.highlights, highlights, []),
    faq: normalized(item.faq, normalizeCheckoutFaqList(item.faq), []),
    confirmed_guide: normalized(item.confirmed_guide, normalizeCheckoutConfirmedGuide(item.confirmed_guide), null),
    summary_blocks: normalized(
      item.summary_blocks,
      normalizeCheckoutBlockOrder(item.summary_blocks, CHECKOUT_SUMMARY_BLOCKS),
      DEFAULT_CHECKOUT_SUMMARY_BLOCKS,
    ),
    payment_blocks: normalized(
      item.payment_blocks,
      normalizeCheckoutBlockOrder(item.payment_blocks, CHECKOUT_PAYMENT_BLOCKS),
      DEFAULT_CHECKOUT_PAYMENT_BLOCKS,
    ),
    confirmed_detail: render ? render.confirmed_detail ?? null : optionalText(item.confirmed_detail),
    expired_detail: render ? render.expired_detail ?? null : optionalText(item.expired_detail),
    disputed_detail: render ? render.disputed_detail ?? null : optionalText(item.disputed_detail),
    closed_detail: render ? render.closed_detail ?? null : optionalText(item.closed_detail),
  };
}

export function parsePublicCheckoutDisplay(item: Record<string, unknown>): Required<PublicCheckoutDisplay> {
  if (
    typeof item.name !== "string" ||
    !item.name ||
    item.name.length > 128 ||
    typeof item.show_product_name !== "boolean" ||
    (item.help_url !== null && typeof item.help_url !== "string")
  ) invalidDisplay();

  return displayFields({ response: item }, {
    name: item.name,
    help_url: checkoutHelpUrl(item.help_url),
    show_product_name: item.show_product_name,
  });
}

export function resolveCheckoutDisplay(
  display?: PublicCheckoutDisplay | null,
  fallback?: {
    readonly systemName?: string | undefined;
    readonly helpUrl?: string | null | undefined;
    readonly showProductName?: boolean | undefined;
  },
): ResolvedCheckoutDisplay {
  const fields = displayFields({ render: display ?? {} }, {
    name: display?.name ?? fallback?.systemName ?? "PerPay",
    help_url: display ? display.help_url : (fallback?.helpUrl ?? null),
    show_product_name: display?.show_product_name ?? (fallback?.showProductName !== false),
  });
  return Object.assign(fields, {
    help_label: fields.help_label ?? DEFAULT_CHECKOUT_HELP_LABEL,
    has_custom_help_label: Boolean(display?.help_label),
  });
}

export function siteDisplayToPublic(
  display: SiteCheckoutDisplay,
  assetVersions?: Partial<CheckoutAssetVersions>,
): PublicCheckoutDisplay {
  return {
    theme_mode: display.checkout_theme_mode,
    desktop_layout: display.checkout_desktop_layout,
    split_reverse: display.checkout_split_reverse,
    brand_accent: display.checkout_brand_accent,
    brand_color: display.checkout_brand_color,
    brand_secondary_color: display.checkout_brand_secondary_color,
    bg_color_light: display.checkout_bg_color_light,
    bg_color_dark: display.checkout_bg_color_dark,
    surface_style: display.checkout_surface_style,
    card_style: display.checkout_card_style,
    card_width: display.checkout_card_width,
    density: display.checkout_density,
    corner_style: display.checkout_corner_style,
    font_style: display.checkout_font_style,
    amount_emphasis: display.checkout_amount_emphasis,
    button_style: display.checkout_button_style,
    button_pill: display.checkout_button_pill,
    logo_version: display.checkout_logo_png_base64
      ? checkoutLogoVersion(display.checkout_logo_png_base64)
      : null,
    logo_shape: display.checkout_logo_shape,
    qr_dot_style: display.checkout_qr_dot_style,
    qr_center_badge: display.checkout_qr_center_badge,
    qr_frame_style: display.checkout_qr_frame_style,
    qr_fg_color: display.checkout_qr_fg_color,
    qr_size: display.checkout_qr_size,
    bg_blur: display.checkout_bg_blur,
    bg_overlay: display.checkout_bg_overlay,
    banner_height: display.checkout_banner_height,
    banner_align: display.checkout_banner_align,
    custom_css: display.checkout_custom_css,
    banner_version: assetVersions?.banner_version ?? null,
    background_version: assetVersions?.background_version ?? null,
    support_qr_version: assetVersions?.support_qr_version ?? null,
    support_qr_label: display.checkout_support_qr_label,
    locale: display.checkout_locale,
    show_locale_toggle: display.checkout_show_locale_toggle,
    auto_return_seconds: display.checkout_auto_return_seconds,
    name: display.checkout_name,
    subtitle: display.checkout_subtitle,
    help_url: display.checkout_help_url,
    help_label: display.checkout_help_label,
    show_brand: display.checkout_show_brand,
    show_product_name: display.checkout_show_product_name,
    show_merchant_order_no: display.checkout_show_merchant_order_no,
    show_countdown: true,
    show_amount_adjustment: true,
    show_alipay_launch: display.checkout_show_alipay_launch,
    show_theme_toggle: display.checkout_show_theme_toggle,
    show_payment_instructions: true,
    show_expired_detail: display.checkout_show_expired_detail,
    show_disputed_detail: display.checkout_show_disputed_detail,
    show_closed_detail: display.checkout_show_closed_detail,
    payment_instructions: display.checkout_show_payment_instructions
      ? display.checkout_payment_instructions
      : null,
    adjustment_hint: display.checkout_show_amount_adjustment
      ? display.checkout_adjustment_hint
      : null,
    notice: display.checkout_notice,
    notice_tone: display.checkout_notice_tone,
    trust_badges: display.checkout_trust_badges,
    pay_heading: display.checkout_pay_heading,
    query_button_label: display.checkout_query_button_label,
    footer_text: display.checkout_footer_text,
    highlights: display.checkout_highlights,
    faq: display.checkout_faq,
    confirmed_guide: display.checkout_confirmed_guide,
    summary_blocks: display.checkout_summary_blocks,
    payment_blocks: display.checkout_payment_blocks,
    confirmed_detail: display.checkout_confirmed_detail,
    expired_detail: display.checkout_show_expired_detail
      ? display.checkout_expired_detail
      : null,
    disputed_detail: display.checkout_show_disputed_detail
      ? display.checkout_disputed_detail
      : null,
    closed_detail: display.checkout_show_closed_detail
      ? display.checkout_closed_detail
      : null,
  };
}

// Applying a preset only changes visual controls. Keep text, assets, CSS and block order.
const baseStyle = {
  checkout_theme_mode: "light",
  checkout_split_reverse: false,
  checkout_brand_accent: "default",
  checkout_brand_color: null,
  checkout_brand_secondary_color: null,
  checkout_bg_color_light: null,
  checkout_bg_color_dark: null,
  checkout_surface_style: "clean",
  checkout_card_style: "elevated",
  checkout_card_width: "standard",
  checkout_density: "comfortable",
  checkout_corner_style: "rounded",
  checkout_font_style: "sans",
  checkout_amount_emphasis: "standard",
  checkout_button_style: "solid",
  checkout_button_pill: false,
  checkout_qr_dot_style: "square",
  checkout_qr_center_badge: "none",
  checkout_qr_frame_style: "minimal",
  checkout_qr_fg_color: null,
  checkout_qr_size: "md",
  checkout_banner_align: "left",
} as const satisfies Partial<CheckoutThemeConfig>;

export interface CheckoutStylePreset {
  readonly id: string;
  readonly name: string;
  readonly subtitle: string;
  readonly preview: {
    readonly surface: string;
    readonly card: string;
    readonly pane: string;
    readonly accent: string;
    readonly secondary?: string;
    readonly ink: string;
    readonly dark?: boolean;
  };
  readonly patch: Partial<CheckoutThemeConfig> & {
    readonly checkout_desktop_layout: CheckoutDesktopLayout;
  };
}

export const CHECKOUT_STYLE_PRESETS: readonly CheckoutStylePreset[] = /* @__PURE__ */ Object.freeze<CheckoutStylePreset[]>([
  {
    id: "minimal-split",
    name: "极简分屏",
    subtitle: "左右分屏 · 跟随系统",
    preview: {
      surface: "#f5f5f6",
      card: "#ffffff",
      pane: "#f4f4f5",
      accent: "#18181b",
      ink: "#18181b",
    },
    patch: {
      ...baseStyle,
      checkout_theme_mode: "system",
      checkout_desktop_layout: "split",
    },
  },
  {
    id: "stripe-indigo",
    name: "靛蓝双栏",
    subtitle: "订单与付款码并排",
    preview: {
      surface: "#f4f6fc",
      card: "#ffffff",
      pane: "#f8f9fd",
      accent: "#4f46e5",
      secondary: "#4338ca",
      ink: "#111827",
    },
    patch: {
      ...baseStyle,
      checkout_desktop_layout: "card",
      checkout_brand_accent: "indigo",
      checkout_brand_color: "#4f46e5",
      checkout_brand_secondary_color: "#4338ca",
      checkout_bg_color_light: "#f4f6fc",
      checkout_bg_color_dark: "#0a0c15",
      checkout_surface_style: "tinted",
      checkout_qr_dot_style: "rounded",
      checkout_qr_fg_color: "#1e1b4b",
    },
  },
  {
    id: "obsidian-focus",
    name: "深色单卡",
    subtitle: "付款码居中 · 订单在下",
    preview: {
      surface: "#09090b",
      card: "#141417",
      pane: "#1b1b1f",
      accent: "#f4f4f5",
      ink: "#f4f4f5",
      dark: true,
    },
    patch: {
      ...baseStyle,
      checkout_theme_mode: "dark",
      checkout_desktop_layout: "compact",
      checkout_bg_color_light: "#f5f5f7",
      checkout_bg_color_dark: "#09090b",
      checkout_surface_style: "tinted",
      checkout_qr_dot_style: "rounded",
      checkout_qr_fg_color: "#111113",
    },
  },
  {
    id: "editorial-receipt",
    name: "纸质小票",
    subtitle: "暖色底 · 虚线分隔",
    preview: {
      surface: "#f2ede4",
      card: "#ffffff",
      pane: "#f8f5ef",
      accent: "#18181b",
      ink: "#18181b",
    },
    patch: {
      ...baseStyle,
      checkout_desktop_layout: "receipt",
      checkout_bg_color_light: "#f2ede4",
      checkout_bg_color_dark: "#121110",
      checkout_corner_style: "sharp",
      checkout_qr_fg_color: "#1c1917",
      checkout_banner_align: "center",
    },
  },
  {
    id: "alpine-azure",
    name: "蓝色收银台",
    subtitle: "浅蓝底 · 顶部品牌栏",
    preview: {
      surface: "#f5f8fd",
      card: "#ffffff",
      pane: "#f7f9fc",
      accent: "#0969da",
      secondary: "#0550ae",
      ink: "#0f172a",
    },
    patch: {
      ...baseStyle,
      checkout_desktop_layout: "cashier",
      checkout_brand_accent: "alipay",
      checkout_brand_color: "#0969da",
      checkout_brand_secondary_color: "#0550ae",
      checkout_bg_color_light: "#f5f8fd",
      checkout_bg_color_dark: "#0a101b",
      checkout_surface_style: "tinted",
      checkout_density: "compact",
      checkout_qr_dot_style: "rounded",
      checkout_qr_fg_color: "#0f172a",
      checkout_banner_align: "center",
    },
  },
]);

export const CHECKOUT_THEME_JSON_SCHEMA = "perpay.checkout.theme.v1" as const;

export interface CheckoutThemeJsonEnvelope {
  readonly schema: typeof CHECKOUT_THEME_JSON_SCHEMA;
  readonly name?: string;
  readonly config: CheckoutThemeConfig;
}

export function exportCheckoutThemeJson(
  display: SiteCheckoutDisplay,
  name?: string,
): string {
  const envelope: CheckoutThemeJsonEnvelope = {
    schema: CHECKOUT_THEME_JSON_SCHEMA,
    ...(name?.trim() ? { name: name.trim() } : {}),
    config: extractCheckoutThemeConfig(display),
  };
  return JSON.stringify(envelope, null, 2);
}

// Process known fields in the original validation order, regardless of JSON key order.
const themeInput = [
  ["checkout_theme_mode", isCheckoutThemeMode],
  ["checkout_desktop_layout", isCheckoutDesktopLayout],
  ["checkout_split_reverse", "bool"],
  ["checkout_brand_accent", isCheckoutBrandAccent],
  ["checkout_brand_color", "hex"],
  ["checkout_brand_secondary_color", "hex"],
  ["checkout_bg_color_light", "hex"],
  ["checkout_bg_color_dark", "hex"],
  ["checkout_surface_style", isCheckoutSurfaceStyle],
  ["checkout_card_style", isCheckoutCardStyle],
  ["checkout_card_width", isCheckoutCardWidth],
  ["checkout_density", isCheckoutDensity],
  ["checkout_corner_style", isCheckoutCornerStyle],
  ["checkout_font_style", isCheckoutFontStyle],
  ["checkout_amount_emphasis", isCheckoutAmountEmphasis],
  ["checkout_button_style", isCheckoutButtonStyle],
  ["checkout_button_pill", "bool"],
  ["checkout_logo_shape", isCheckoutLogoShape],
  ["checkout_qr_dot_style", isCheckoutQrDotStyle],
  ["checkout_qr_center_badge", isCheckoutQrCenterBadge],
  ["checkout_qr_frame_style", isCheckoutQrFrameStyle],
  ["checkout_qr_fg_color", "hex"],
  ["checkout_qr_size", isCheckoutQrSize],
  ["checkout_banner_height", isCheckoutBannerHeight],
  ["checkout_banner_align", isCheckoutBannerAlign],
] as const satisfies readonly [keyof CheckoutThemeConfig, "bool" | "hex" | ((value: unknown) => boolean)][];

/**
 * Safely parses a JSON theme file (either full envelope `{ schema, config }` or raw config object),
 * validating every field strictly and rejecting malformed values with a human-readable error.
 */
export function parseCheckoutThemeJson(
  rawJson: string,
): { readonly ok: true; readonly name: string | null; readonly config: Partial<CheckoutThemeConfig> }
  | { readonly ok: false; readonly error: string } {
  let parsed: unknown;
  try {
    parsed = JSON.parse(rawJson);
  } catch {
    return { ok: false, error: "JSON 格式不正确，请检查文件内容。" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { ok: false, error: "主题文件必须是 JSON 对象。" };
  }
  const root = parsed as Record<string, unknown>;
  let name: string | null = null;
  let source = root;
  if ("config" in root) {
    if (root.schema !== undefined && root.schema !== CHECKOUT_THEME_JSON_SCHEMA) {
      return { ok: false, error: "不支持的主题文件版本。" };
    }
    if (!root.config || typeof root.config !== "object" || Array.isArray(root.config)) {
      return { ok: false, error: "主题配置字段格式无效。" };
    }
    if (typeof root.name === "string" && root.name.trim()) {
      const normalizedName = normalizeCheckoutOptionalText(root.name.trim().slice(0, 40), 40);
      if (normalizedName === undefined) {
        return { ok: false, error: "主题名称包含不允许的控制字符或格式无效。" };
      }
      name = normalizedName;
    }
    source = root.config as Record<string, unknown>;
  }

  const out: Record<string, unknown> = {};
  for (const [key, rule] of themeInput) {
    const value = source[key];
    if (value === undefined) continue;
    const label = CHECKOUT_THEME_FIELD_LABELS[key];
    if (rule === "hex") {
      const hex = normalizeCheckoutHexColor(value);
      if (hex === undefined) return { ok: false, error: `${label}必须是 #RRGGBB 格式。` };
      out[key] = hex;
    } else if (rule === "bool") {
      if (typeof value !== "boolean") return { ok: false, error: `${label}必须为布尔值。` };
      out[key] = value;
    } else {
      if (!rule(value)) return { ok: false, error: `${label}取值无效。` };
      out[key] = value;
    }
  }

  if (source.checkout_bg_blur !== undefined) {
    if (!isCheckoutBgBlur(source.checkout_bg_blur)) {
      return { ok: false, error: "背景模糊度必须为 0–24 的整数。" };
    }
    out.checkout_bg_blur = source.checkout_bg_blur;
  }
  if (source.checkout_bg_overlay !== undefined) {
    if (!isCheckoutBgOverlay(source.checkout_bg_overlay)) {
      return { ok: false, error: "背景遮罩深度必须为 0–80 的整数。" };
    }
    out.checkout_bg_overlay = source.checkout_bg_overlay;
  }
  if (source.checkout_summary_blocks !== undefined) {
    const blocks = normalizeCheckoutBlockOrder(
      source.checkout_summary_blocks,
      CHECKOUT_SUMMARY_BLOCKS,
    );
    if (!blocks) return { ok: false, error: "左侧区块排序格式无效。" };
    out.checkout_summary_blocks = blocks;
  }
  if (source.checkout_payment_blocks !== undefined) {
    const blocks = normalizeCheckoutBlockOrder(
      source.checkout_payment_blocks,
      CHECKOUT_PAYMENT_BLOCKS,
    );
    if (!blocks) return { ok: false, error: "付款区排序格式无效。" };
    out.checkout_payment_blocks = blocks;
  }

  if (source.checkout_custom_css !== undefined) {
    if (source.checkout_custom_css === null || source.checkout_custom_css === "") {
      out.checkout_custom_css = null;
    } else if (typeof source.checkout_custom_css !== "string") {
      return { ok: false, error: "自定义 CSS 必须为字符串。" };
    } else {
      const check = sanitizeCheckoutCustomCss(source.checkout_custom_css);
      if (!check.ok) {
        return { ok: false, error: check.error };
      }
      out.checkout_custom_css = source.checkout_custom_css.trim() || null;
    }
  }

  if (Object.keys(out).length === 0) {
    return { ok: false, error: "未在 JSON 中找到可导入的收银台主题字段。" };
  }

  return {
    ok: true,
    name,
    config: out as Partial<CheckoutThemeConfig>,
  };
}

export {
  CHECKOUT_CUSTOM_CSS_MAX_LENGTH,
  isCheckoutHexColor,
  normalizeCheckoutCustomCss,
  normalizeCheckoutHexColor,
  sanitizeCheckoutCustomCss,
};
