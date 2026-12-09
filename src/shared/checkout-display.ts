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

export function isCheckoutThemeId(value: unknown): value is string {
  return typeof value === "string" && CHECKOUT_THEME_ID_PATTERN.test(value);
}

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

export const CHECKOUT_THEME_MODES = ["system", "light", "dark"] as const;
export type CheckoutThemeMode = (typeof CHECKOUT_THEME_MODES)[number];
export const DEFAULT_CHECKOUT_THEME_MODE: CheckoutThemeMode = "system";
export const CHECKOUT_THEME_MODE_LABELS: Readonly<Record<CheckoutThemeMode, string>> =
  Object.freeze({
    system: "跟随买家系统",
    light: "默认浅色",
    dark: "默认深色",
  });
export function isCheckoutThemeMode(value: unknown): value is CheckoutThemeMode {
  return typeof value === "string" && (CHECKOUT_THEME_MODES as readonly string[]).includes(value);
}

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

export function isCheckoutBrandAccent(
  value: unknown,
): value is CheckoutBrandAccent {
  return (
    typeof value === "string" &&
    (CHECKOUT_BRAND_ACCENTS as readonly string[]).includes(value)
  );
}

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
  split: "经典 50/50 宽屏双栏",
  showcase: "左品牌主视觉 + 右悬浮扫码岛",
  terminal: "1px 精密网格开发者控制台",
  cashier: "顶栏简报 + 居中立牌主舞台",
  banner: "顶部沉浸横幅 + 双栏内容",
  card: "精致悬浮双栏卡片",
  compact: "极简居中单栏",
  receipt: "锯齿撕裂票据与虚线账单",
});

export function isCheckoutDesktopLayout(
  value: unknown,
): value is CheckoutDesktopLayout {
  return (
    typeof value === "string" &&
    (CHECKOUT_DESKTOP_LAYOUTS as readonly string[]).includes(value)
  );
}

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
export function isCheckoutSurfaceStyle(value: unknown): value is CheckoutSurfaceStyle {
  return typeof value === "string" && (CHECKOUT_SURFACE_STYLES as readonly string[]).includes(value);
}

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
export function isCheckoutCardStyle(value: unknown): value is CheckoutCardStyle {
  return typeof value === "string" && (CHECKOUT_CARD_STYLES as readonly string[]).includes(value);
}

export const CHECKOUT_CORNER_STYLES = ["sharp", "rounded", "soft"] as const;
export type CheckoutCornerStyle = (typeof CHECKOUT_CORNER_STYLES)[number];
export const DEFAULT_CHECKOUT_CORNER_STYLE: CheckoutCornerStyle = "rounded";
export const CHECKOUT_CORNER_STYLE_LABELS: Readonly<Record<CheckoutCornerStyle, string>> =
  Object.freeze({
    sharp: "利落微角",
    rounded: "标准圆角",
    soft: "柔和超大圆角",
  });
export function isCheckoutCornerStyle(value: unknown): value is CheckoutCornerStyle {
  return typeof value === "string" && (CHECKOUT_CORNER_STYLES as readonly string[]).includes(value);
}

export const CHECKOUT_FONT_STYLES = ["sans", "serif", "mono"] as const;
export type CheckoutFontStyle = (typeof CHECKOUT_FONT_STYLES)[number];
export const DEFAULT_CHECKOUT_FONT_STYLE: CheckoutFontStyle = "sans";
export const CHECKOUT_FONT_STYLE_LABELS: Readonly<Record<CheckoutFontStyle, string>> =
  Object.freeze({
    sans: "现代无衬线",
    serif: "典雅衬线",
    mono: "极客等宽",
  });
export function isCheckoutFontStyle(value: unknown): value is CheckoutFontStyle {
  return typeof value === "string" && (CHECKOUT_FONT_STYLES as readonly string[]).includes(value);
}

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
export function isCheckoutButtonStyle(value: unknown): value is CheckoutButtonStyle {
  return typeof value === "string" && (CHECKOUT_BUTTON_STYLES as readonly string[]).includes(value);
}

export const CHECKOUT_LOGO_SHAPES = ["rounded", "circle", "wide"] as const;
export type CheckoutLogoShape = (typeof CHECKOUT_LOGO_SHAPES)[number];
export const DEFAULT_CHECKOUT_LOGO_SHAPE: CheckoutLogoShape = "rounded";
export const CHECKOUT_LOGO_SHAPE_LABELS: Readonly<Record<CheckoutLogoShape, string>> =
  Object.freeze({
    rounded: "圆角方标",
    circle: "正圆徽章",
    wide: "横版商标",
  });
export function isCheckoutLogoShape(value: unknown): value is CheckoutLogoShape {
  return typeof value === "string" && (CHECKOUT_LOGO_SHAPES as readonly string[]).includes(value);
}

export const CHECKOUT_QR_DOT_STYLES = ["square", "rounded"] as const;
export type CheckoutQrDotStyle = (typeof CHECKOUT_QR_DOT_STYLES)[number];
export const DEFAULT_CHECKOUT_QR_DOT_STYLE: CheckoutQrDotStyle = "square";
export const CHECKOUT_QR_DOT_STYLE_LABELS: Readonly<Record<CheckoutQrDotStyle, string>> =
  Object.freeze({
    square: "标准方点",
    rounded: "圆润码点",
  });
export function isCheckoutQrDotStyle(value: unknown): value is CheckoutQrDotStyle {
  return typeof value === "string" && (CHECKOUT_QR_DOT_STYLES as readonly string[]).includes(value);
}

export const CHECKOUT_QR_CENTER_BADGES = ["none", "alipay", "logo"] as const;
export type CheckoutQrCenterBadge = (typeof CHECKOUT_QR_CENTER_BADGES)[number];
export const DEFAULT_CHECKOUT_QR_CENTER_BADGE: CheckoutQrCenterBadge = "none";
export const CHECKOUT_QR_CENTER_BADGE_LABELS: Readonly<Record<CheckoutQrCenterBadge, string>> =
  Object.freeze({
    none: "无角标",
    alipay: "支付宝图标",
    logo: "商户 Logo",
  });
export function isCheckoutQrCenterBadge(value: unknown): value is CheckoutQrCenterBadge {
  return (
    typeof value === "string" &&
    (CHECKOUT_QR_CENTER_BADGES as readonly string[]).includes(value)
  );
}

export const CHECKOUT_QR_FRAME_STYLES = ["minimal", "accent", "standee"] as const;
export type CheckoutQrFrameStyle = (typeof CHECKOUT_QR_FRAME_STYLES)[number];
export const DEFAULT_CHECKOUT_QR_FRAME_STYLE: CheckoutQrFrameStyle = "minimal";
export const CHECKOUT_QR_FRAME_STYLE_LABELS: Readonly<Record<CheckoutQrFrameStyle, string>> =
  Object.freeze({
    minimal: "极简白框",
    accent: "品牌描边",
    standee: "支付宝立牌",
  });
export function isCheckoutQrFrameStyle(value: unknown): value is CheckoutQrFrameStyle {
  return (
    typeof value === "string" &&
    (CHECKOUT_QR_FRAME_STYLES as readonly string[]).includes(value)
  );
}

export const CHECKOUT_BANNER_HEIGHTS = ["sm", "md", "lg"] as const;
export type CheckoutBannerHeight = (typeof CHECKOUT_BANNER_HEIGHTS)[number];
export const DEFAULT_CHECKOUT_BANNER_HEIGHT: CheckoutBannerHeight = "md";
export const CHECKOUT_BANNER_HEIGHT_LABELS: Readonly<Record<CheckoutBannerHeight, string>> =
  Object.freeze({
    sm: "紧凑 (112px)",
    md: "标准 (156px)",
    lg: "大气 (212px)",
  });
export function isCheckoutBannerHeight(value: unknown): value is CheckoutBannerHeight {
  return (
    typeof value === "string" &&
    (CHECKOUT_BANNER_HEIGHTS as readonly string[]).includes(value)
  );
}

export const CHECKOUT_BANNER_ALIGNS = ["left", "center"] as const;
export type CheckoutBannerAlign = (typeof CHECKOUT_BANNER_ALIGNS)[number];
export const DEFAULT_CHECKOUT_BANNER_ALIGN: CheckoutBannerAlign = "left";
export const CHECKOUT_BANNER_ALIGN_LABELS: Readonly<Record<CheckoutBannerAlign, string>> =
  Object.freeze({
    left: "左对齐",
    center: "居中展示",
  });
export function isCheckoutBannerAlign(value: unknown): value is CheckoutBannerAlign {
  return (
    typeof value === "string" &&
    (CHECKOUT_BANNER_ALIGNS as readonly string[]).includes(value)
  );
}

export const CHECKOUT_QR_SIZES = ["sm", "md", "lg"] as const;
export type CheckoutQrSize = (typeof CHECKOUT_QR_SIZES)[number];
export const DEFAULT_CHECKOUT_QR_SIZE: CheckoutQrSize = "md";
export const CHECKOUT_QR_SIZE_LABELS: Readonly<Record<CheckoutQrSize, string>> =
  Object.freeze({
    sm: "精巧",
    md: "标准",
    lg: "大码",
  });
export function isCheckoutQrSize(value: unknown): value is CheckoutQrSize {
  return (
    typeof value === "string" &&
    (CHECKOUT_QR_SIZES as readonly string[]).includes(value)
  );
}

export const CHECKOUT_DENSITIES = ["compact", "comfortable", "spacious"] as const;
export type CheckoutDensity = (typeof CHECKOUT_DENSITIES)[number];
export const DEFAULT_CHECKOUT_DENSITY: CheckoutDensity = "comfortable";
export const CHECKOUT_DENSITY_LABELS: Readonly<Record<CheckoutDensity, string>> =
  Object.freeze({
    compact: "紧凑",
    comfortable: "舒适",
    spacious: "宽松",
  });
export function isCheckoutDensity(value: unknown): value is CheckoutDensity {
  return (
    typeof value === "string" &&
    (CHECKOUT_DENSITIES as readonly string[]).includes(value)
  );
}

export const CHECKOUT_CARD_WIDTHS = ["narrow", "standard", "wide"] as const;
export type CheckoutCardWidth = (typeof CHECKOUT_CARD_WIDTHS)[number];
export const DEFAULT_CHECKOUT_CARD_WIDTH: CheckoutCardWidth = "standard";
export const CHECKOUT_CARD_WIDTH_LABELS: Readonly<Record<CheckoutCardWidth, string>> =
  Object.freeze({
    narrow: "收窄",
    standard: "标准",
    wide: "宽屏",
  });
export function isCheckoutCardWidth(value: unknown): value is CheckoutCardWidth {
  return (
    typeof value === "string" &&
    (CHECKOUT_CARD_WIDTHS as readonly string[]).includes(value)
  );
}

export const CHECKOUT_AMOUNT_EMPHASES = ["standard", "hero"] as const;
export type CheckoutAmountEmphasis = (typeof CHECKOUT_AMOUNT_EMPHASES)[number];
export const DEFAULT_CHECKOUT_AMOUNT_EMPHASIS: CheckoutAmountEmphasis = "standard";
export const CHECKOUT_AMOUNT_EMPHASIS_LABELS: Readonly<Record<CheckoutAmountEmphasis, string>> =
  Object.freeze({
    standard: "常规克制",
    hero: "视觉焦点",
  });
export function isCheckoutAmountEmphasis(value: unknown): value is CheckoutAmountEmphasis {
  return (
    typeof value === "string" &&
    (CHECKOUT_AMOUNT_EMPHASES as readonly string[]).includes(value)
  );
}

export const CHECKOUT_NOTICE_TONES = ["info", "warning", "danger", "success"] as const;
export type CheckoutNoticeTone = (typeof CHECKOUT_NOTICE_TONES)[number];
export const DEFAULT_CHECKOUT_NOTICE_TONE: CheckoutNoticeTone = "info";
export const CHECKOUT_NOTICE_TONE_LABELS: Readonly<Record<CheckoutNoticeTone, string>> =
  Object.freeze({
    info: "普通提示",
    warning: "重要提醒",
    danger: "防骗警告",
    success: "优惠/福利",
  });
export function isCheckoutNoticeTone(value: unknown): value is CheckoutNoticeTone {
  return typeof value === "string" && (CHECKOUT_NOTICE_TONES as readonly string[]).includes(value);
}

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
  Object.freeze([
    "notice",
    "order_meta",
    "breakdown",
    "highlights",
    "trust_badges",
    "faq",
  ]);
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
  Object.freeze(["header", "amount", "qr", "instructions", "actions"]);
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
  const seen = new Set<T>();
  const ordered: T[] = [];
  for (const item of value) {
    if (typeof item !== "string" || !(allowed as readonly string[]).includes(item)) {
      return undefined;
    }
    const typed = item as T;
    if (seen.has(typed)) return undefined;
    seen.add(typed);
    ordered.push(typed);
  }
  for (const fallback of allowed) {
    if (!seen.has(fallback)) {
      ordered.push(fallback);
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

/**
 * Reusable theme config stored in checkout_themes and exported/imported as JSON.
 * Deliberately excludes site identity fields (checkout_name, checkout_help_url,
 * checkout_logo_png_base64, checkout_theme_id) so a single theme can cleanly serve
 * multiple websites without overwriting each site's brand identity.
 */
export type CheckoutThemeConfig = Omit<
  SiteCheckoutDisplayDefaults,
  "checkout_theme_id" | "checkout_logo_png_base64"
> & {
  readonly checkout_show_product_name?: boolean;
};

export function extractCheckoutThemeConfig(
  display: SiteCheckoutDisplay,
): CheckoutThemeConfig {
  const {
    checkout_theme_id: _themeId,
    checkout_logo_png_base64: _logo,
    checkout_name: _name,
    checkout_help_url: _helpUrl,
    ...rest
  } = display;
  return {
    ...rest,
    checkout_trust_badges: [...display.checkout_trust_badges],
    checkout_highlights: [...display.checkout_highlights],
    checkout_faq: display.checkout_faq.map((item) => ({ q: item.q, a: item.a })),
    checkout_confirmed_guide: display.checkout_confirmed_guide
      ? { ...display.checkout_confirmed_guide }
      : null,
    checkout_summary_blocks: [...display.checkout_summary_blocks],
    checkout_payment_blocks: [...display.checkout_payment_blocks],
  };
}

export function applyCheckoutThemeConfigToDisplay(
  current: SiteCheckoutDisplay,
  themeConfig: Partial<CheckoutThemeConfig>,
  themeId: string | null = current.checkout_theme_id,
): SiteCheckoutDisplay {
  return {
    ...current,
    ...themeConfig,
    checkout_theme_id: themeId,
    // Always preserve per-site identity fields
    checkout_name: current.checkout_name,
    checkout_help_url: current.checkout_help_url,
    checkout_logo_png_base64: current.checkout_logo_png_base64,
    checkout_show_product_name:
      themeConfig.checkout_show_product_name ?? current.checkout_show_product_name,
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

export interface ResolvedCheckoutDisplay {
  readonly theme_mode: CheckoutThemeMode;
  readonly desktop_layout: CheckoutDesktopLayout;
  readonly split_reverse: boolean;
  readonly brand_accent: CheckoutBrandAccent;
  readonly brand_color: string | null;
  readonly brand_secondary_color: string | null;
  readonly bg_color_light: string | null;
  readonly bg_color_dark: string | null;
  readonly surface_style: CheckoutSurfaceStyle;
  readonly card_style: CheckoutCardStyle;
  readonly card_width: CheckoutCardWidth;
  readonly density: CheckoutDensity;
  readonly corner_style: CheckoutCornerStyle;
  readonly font_style: CheckoutFontStyle;
  readonly amount_emphasis: CheckoutAmountEmphasis;
  readonly button_style: CheckoutButtonStyle;
  readonly button_pill: boolean;
  readonly logo_version: string | null;
  readonly logo_shape: CheckoutLogoShape;
  readonly qr_dot_style: CheckoutQrDotStyle;
  readonly qr_center_badge: CheckoutQrCenterBadge;
  readonly qr_frame_style: CheckoutQrFrameStyle;
  readonly qr_fg_color: string | null;
  readonly qr_size: CheckoutQrSize;
  readonly bg_blur: number;
  readonly bg_overlay: number;
  readonly banner_height: CheckoutBannerHeight;
  readonly banner_align: CheckoutBannerAlign;
  readonly custom_css: string | null;
  readonly banner_version: string | null;
  readonly background_version: string | null;
  readonly support_qr_version: string | null;
  readonly support_qr_label: string | null;
  readonly locale: CheckoutLocale;
  readonly show_locale_toggle: boolean;
  readonly auto_return_seconds: number | null;
  readonly name: string;
  readonly subtitle: string | null;
  readonly help_url: string | null;
  readonly help_label: string;
  readonly has_custom_help_label: boolean;
  readonly show_brand: boolean;
  readonly show_product_name: boolean;
  readonly show_merchant_order_no: boolean;
  readonly show_countdown: boolean;
  readonly show_amount_adjustment: boolean;
  readonly show_alipay_launch: boolean;
  readonly show_theme_toggle: boolean;
  readonly show_payment_instructions: boolean;
  readonly show_expired_detail: boolean;
  readonly show_disputed_detail: boolean;
  readonly show_closed_detail: boolean;
  readonly payment_instructions: string | null;
  readonly adjustment_hint: string | null;
  readonly notice: string | null;
  readonly notice_tone: CheckoutNoticeTone;
  readonly trust_badges: readonly string[];
  readonly pay_heading: string | null;
  readonly query_button_label: string | null;
  readonly footer_text: string | null;
  readonly highlights: readonly string[];
  readonly faq: readonly CheckoutFaqItem[];
  readonly confirmed_guide: CheckoutConfirmedGuide | null;
  readonly summary_blocks: readonly CheckoutSummaryBlock[];
  readonly payment_blocks: readonly CheckoutPaymentBlock[];
  readonly confirmed_detail: string | null;
  readonly expired_detail: string | null;
  readonly disputed_detail: string | null;
  readonly closed_detail: string | null;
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
    result = result.replaceAll("{offset}", variables.offset);
  }
  return result;
}

export function resolveCheckoutDisplay(
  display?: PublicCheckoutDisplay | null,
  fallback?: {
    readonly systemName?: string | undefined;
    readonly helpUrl?: string | null | undefined;
    readonly showProductName?: boolean | undefined;
  },
): ResolvedCheckoutDisplay {
  const brandColor = normalizeCheckoutHexColor(display?.brand_color ?? null) ?? null;
  const brandSecondaryColor =
    normalizeCheckoutHexColor(display?.brand_secondary_color ?? null) ?? null;
  const qrFgColor = normalizeCheckoutHexColor(display?.qr_fg_color ?? null) ?? null;
  const bgLight = normalizeCheckoutHexColor(display?.bg_color_light ?? null) ?? null;
  const bgDark = normalizeCheckoutHexColor(display?.bg_color_dark ?? null) ?? null;
  const customCss = normalizeCheckoutCustomCss(display?.custom_css ?? null) ?? null;
  const trustBadges =
    normalizeCheckoutStringList(
      display?.trust_badges ?? [],
      CHECKOUT_TRUST_BADGES_MAX_COUNT,
      CHECKOUT_TRUST_BADGE_MAX_LENGTH,
    ) ?? [];
  const highlights =
    normalizeCheckoutStringList(
      display?.highlights ?? [],
      CHECKOUT_HIGHLIGHTS_MAX_COUNT,
      CHECKOUT_HIGHLIGHT_MAX_LENGTH,
    ) ?? [];
  const faq = normalizeCheckoutFaqList(display?.faq ?? []) ?? [];
  const confirmedGuide =
    display?.confirmed_guide === undefined
      ? null
      : (normalizeCheckoutConfirmedGuide(display.confirmed_guide) ?? null);
  const summaryBlocks =
    (display?.summary_blocks
      ? normalizeCheckoutBlockOrder(display.summary_blocks, CHECKOUT_SUMMARY_BLOCKS)
      : undefined) ?? DEFAULT_CHECKOUT_SUMMARY_BLOCKS;
  const paymentBlocks =
    (display?.payment_blocks
      ? normalizeCheckoutBlockOrder(display.payment_blocks, CHECKOUT_PAYMENT_BLOCKS)
      : undefined) ?? DEFAULT_CHECKOUT_PAYMENT_BLOCKS;

  return {
    theme_mode: isCheckoutThemeMode(display?.theme_mode)
      ? display.theme_mode
      : DEFAULT_CHECKOUT_THEME_MODE,
    desktop_layout: isCheckoutDesktopLayout(display?.desktop_layout)
      ? display.desktop_layout
      : DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
    split_reverse: display?.split_reverse ?? false,
    brand_accent: isCheckoutBrandAccent(display?.brand_accent)
      ? display.brand_accent
      : DEFAULT_CHECKOUT_BRAND_ACCENT,
    brand_color: brandColor,
    brand_secondary_color: brandSecondaryColor,
    bg_color_light: bgLight,
    bg_color_dark: bgDark,
    surface_style: isCheckoutSurfaceStyle(display?.surface_style)
      ? display.surface_style
      : DEFAULT_CHECKOUT_SURFACE_STYLE,
    card_style: isCheckoutCardStyle(display?.card_style)
      ? display.card_style
      : DEFAULT_CHECKOUT_CARD_STYLE,
    card_width: isCheckoutCardWidth(display?.card_width)
      ? display.card_width
      : DEFAULT_CHECKOUT_CARD_WIDTH,
    density: isCheckoutDensity(display?.density)
      ? display.density
      : DEFAULT_CHECKOUT_DENSITY,
    corner_style: isCheckoutCornerStyle(display?.corner_style)
      ? display.corner_style
      : DEFAULT_CHECKOUT_CORNER_STYLE,
    font_style: isCheckoutFontStyle(display?.font_style)
      ? display.font_style
      : DEFAULT_CHECKOUT_FONT_STYLE,
    amount_emphasis: isCheckoutAmountEmphasis(display?.amount_emphasis)
      ? display.amount_emphasis
      : DEFAULT_CHECKOUT_AMOUNT_EMPHASIS,
    button_style: isCheckoutButtonStyle(display?.button_style)
      ? display.button_style
      : DEFAULT_CHECKOUT_BUTTON_STYLE,
    button_pill: display?.button_pill ?? false,
    logo_version: isCheckoutLogoVersion(display?.logo_version)
      ? display.logo_version
      : null,
    logo_shape: isCheckoutLogoShape(display?.logo_shape)
      ? display.logo_shape
      : DEFAULT_CHECKOUT_LOGO_SHAPE,
    qr_dot_style: isCheckoutQrDotStyle(display?.qr_dot_style)
      ? display.qr_dot_style
      : DEFAULT_CHECKOUT_QR_DOT_STYLE,
    qr_center_badge: isCheckoutQrCenterBadge(display?.qr_center_badge)
      ? display.qr_center_badge
      : DEFAULT_CHECKOUT_QR_CENTER_BADGE,
    qr_frame_style: isCheckoutQrFrameStyle(display?.qr_frame_style)
      ? display.qr_frame_style
      : DEFAULT_CHECKOUT_QR_FRAME_STYLE,
    qr_fg_color: qrFgColor,
    qr_size: isCheckoutQrSize(display?.qr_size)
      ? display.qr_size
      : DEFAULT_CHECKOUT_QR_SIZE,
    bg_blur: isCheckoutBgBlur(display?.bg_blur)
      ? display.bg_blur
      : DEFAULT_CHECKOUT_BG_BLUR,
    bg_overlay: isCheckoutBgOverlay(display?.bg_overlay)
      ? display.bg_overlay
      : DEFAULT_CHECKOUT_BG_OVERLAY,
    banner_height: isCheckoutBannerHeight(display?.banner_height)
      ? display.banner_height
      : DEFAULT_CHECKOUT_BANNER_HEIGHT,
    banner_align: isCheckoutBannerAlign(display?.banner_align)
      ? display.banner_align
      : DEFAULT_CHECKOUT_BANNER_ALIGN,
    custom_css: customCss,
    banner_version: isCheckoutAssetVersion(display?.banner_version)
      ? display.banner_version
      : null,
    background_version: isCheckoutAssetVersion(display?.background_version)
      ? display.background_version
      : null,
    support_qr_version: isCheckoutAssetVersion(display?.support_qr_version)
      ? display.support_qr_version
      : null,
    support_qr_label: display?.support_qr_label ?? null,
    locale: isCheckoutLocale(display?.locale)
      ? display.locale
      : DEFAULT_CHECKOUT_LOCALE,
    show_locale_toggle: display?.show_locale_toggle ?? false,
    auto_return_seconds: isCheckoutAutoReturnSeconds(
      display?.auto_return_seconds,
    )
      ? display.auto_return_seconds
      : DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS,
    name: display?.name ?? fallback?.systemName ?? "PerPay",
    subtitle: display?.subtitle ?? null,
    help_url: display ? display.help_url : (fallback?.helpUrl ?? null),
    help_label: display?.help_label ?? DEFAULT_CHECKOUT_HELP_LABEL,
    has_custom_help_label: Boolean(display?.help_label),
    show_brand: display?.show_brand ?? true,
    show_product_name:
      display?.show_product_name ?? (fallback?.showProductName !== false),
    show_merchant_order_no: display?.show_merchant_order_no ?? true,
    show_countdown: display?.show_countdown ?? true,
    show_amount_adjustment: display?.show_amount_adjustment ?? true,
    show_alipay_launch: display?.show_alipay_launch ?? true,
    show_theme_toggle: display?.show_theme_toggle ?? false,
    show_payment_instructions: display?.show_payment_instructions ?? true,
    show_expired_detail: display?.show_expired_detail ?? true,
    show_disputed_detail: display?.show_disputed_detail ?? true,
    show_closed_detail: display?.show_closed_detail ?? true,
    payment_instructions: display?.payment_instructions ?? null,
    adjustment_hint: display?.adjustment_hint ?? null,
    notice: display?.notice ?? null,
    notice_tone: isCheckoutNoticeTone(display?.notice_tone)
      ? display.notice_tone
      : DEFAULT_CHECKOUT_NOTICE_TONE,
    trust_badges: trustBadges,
    pay_heading: display?.pay_heading ?? null,
    query_button_label: display?.query_button_label ?? null,
    footer_text: display?.footer_text ?? null,
    highlights,
    faq,
    confirmed_guide: confirmedGuide,
    summary_blocks: summaryBlocks,
    payment_blocks: paymentBlocks,
    confirmed_detail: display?.confirmed_detail ?? null,
    expired_detail: display?.expired_detail ?? null,
    disputed_detail: display?.disputed_detail ?? null,
    closed_detail: display?.closed_detail ?? null,
  };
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
    show_countdown: display.checkout_show_countdown,
    show_amount_adjustment: display.checkout_show_amount_adjustment,
    show_alipay_launch: display.checkout_show_alipay_launch,
    show_theme_toggle: display.checkout_show_theme_toggle,
    show_payment_instructions: display.checkout_show_payment_instructions,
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

export interface CheckoutStylePreset {
  readonly id: string;
  readonly name: string;
  readonly tag: string;
  readonly summary: string;
  readonly previewSwatch: string;
  readonly previewSecondary: string;
  readonly previewSurface: string;
  readonly patch: Partial<CheckoutThemeConfig>;
}

export const CHECKOUT_STYLE_PRESETS: readonly CheckoutStylePreset[] = Object.freeze([
  {
    id: "brand-showcase",
    name: "沉浸展台",
    tag: "旗舰推荐",
    summary: "主视觉展台 · 悬浮扫码岛",
    previewSwatch: "#2563eb",
    previewSecondary: "#0284c7",
    previewSurface: "#f1f6ff",
    patch: {
      checkout_theme_mode: "light",
      checkout_desktop_layout: "showcase",
      checkout_split_reverse: false,
      checkout_brand_accent: "alipay",
      checkout_brand_color: "#2563eb",
      checkout_brand_secondary_color: "#0284c7",
      checkout_bg_color_light: "#f4f7fc",
      checkout_bg_color_dark: null,
      checkout_surface_style: "mesh",
      checkout_card_style: "elevated",
      checkout_card_width: "standard",
      checkout_density: "comfortable",
      checkout_corner_style: "soft",
      checkout_font_style: "sans",
      checkout_amount_emphasis: "hero",
      checkout_button_style: "gradient",
      checkout_button_pill: true,
      checkout_qr_dot_style: "rounded",
      checkout_qr_center_badge: "alipay",
      checkout_qr_frame_style: "accent",
      checkout_qr_fg_color: "#0f2d66",
      checkout_qr_size: "md",
      checkout_banner_align: "left",
      checkout_custom_css: null,
    },
  },
  {
    id: "dark-geek",
    name: "极客终端",
    tag: "AI / SaaS",
    summary: "1px 精密网格 · 控制台风",
    previewSwatch: "#10b981",
    previewSecondary: "#06b6d4",
    previewSurface: "#090d11",
    patch: {
      checkout_theme_mode: "dark",
      checkout_desktop_layout: "terminal",
      checkout_split_reverse: false,
      checkout_brand_accent: "emerald",
      checkout_brand_color: "#10b981",
      checkout_brand_secondary_color: "#06b6d4",
      checkout_bg_color_light: null,
      checkout_bg_color_dark: "#080c10",
      checkout_surface_style: "grid",
      checkout_card_style: "bordered",
      checkout_card_width: "standard",
      checkout_density: "compact",
      checkout_corner_style: "sharp",
      checkout_font_style: "mono",
      checkout_amount_emphasis: "hero",
      checkout_button_style: "solid",
      checkout_button_pill: false,
      checkout_qr_dot_style: "rounded",
      checkout_qr_center_badge: "none",
      checkout_qr_frame_style: "accent",
      checkout_qr_fg_color: "#064e3b",
      checkout_qr_size: "md",
      checkout_banner_align: "left",
      checkout_custom_css: null,
    },
  },
  {
    id: "alipay-standee",
    name: "支付宝立牌",
    tag: "高转化",
    summary: "聚焦扫码台 · 海洋蓝立牌",
    previewSwatch: "#1677ff",
    previewSecondary: "#0284c7",
    previewSurface: "#eff6ff",
    patch: {
      checkout_theme_mode: "light",
      checkout_desktop_layout: "cashier",
      checkout_split_reverse: false,
      checkout_brand_accent: "alipay",
      checkout_brand_color: "#1677ff",
      checkout_brand_secondary_color: "#0284c7",
      checkout_bg_color_light: "#f0f7ff",
      checkout_bg_color_dark: null,
      checkout_surface_style: "tinted",
      checkout_card_style: "elevated",
      checkout_card_width: "standard",
      checkout_density: "comfortable",
      checkout_corner_style: "soft",
      checkout_font_style: "sans",
      checkout_amount_emphasis: "hero",
      checkout_button_style: "gradient",
      checkout_button_pill: true,
      checkout_qr_dot_style: "rounded",
      checkout_qr_center_badge: "alipay",
      checkout_qr_frame_style: "standee",
      checkout_qr_fg_color: "#003a8c",
      checkout_qr_size: "md",
      checkout_banner_align: "center",
      checkout_custom_css: null,
    },
  },
  {
    id: "boutique-receipt",
    name: "精品小票",
    tag: "独立商店",
    summary: "锯齿撕裂票据 · 暖纸波点",
    previewSwatch: "#18181b",
    previewSecondary: "#52525b",
    previewSurface: "#f3f1eb",
    patch: {
      checkout_theme_mode: "light",
      checkout_desktop_layout: "receipt",
      checkout_split_reverse: false,
      checkout_brand_accent: "default",
      checkout_brand_color: "#18181b",
      checkout_brand_secondary_color: null,
      checkout_bg_color_light: "#f2efe8",
      checkout_bg_color_dark: null,
      checkout_surface_style: "dots",
      checkout_card_style: "flat",
      checkout_card_width: "standard",
      checkout_density: "comfortable",
      checkout_corner_style: "sharp",
      checkout_font_style: "mono",
      checkout_amount_emphasis: "standard",
      checkout_button_style: "solid",
      checkout_button_pill: false,
      checkout_qr_dot_style: "square",
      checkout_qr_center_badge: "none",
      checkout_qr_frame_style: "minimal",
      checkout_qr_fg_color: null,
      checkout_qr_size: "md",
      checkout_banner_align: "center",
      checkout_custom_css: null,
    },
  },
  {
    id: "brand-aurora",
    name: "极光玻璃",
    tag: "创意品牌",
    summary: "居中大横幅 · 极光毛玻璃",
    previewSwatch: "#4f46e5",
    previewSecondary: "#ec4899",
    previewSurface: "#eef2ff",
    patch: {
      checkout_theme_mode: "system",
      checkout_desktop_layout: "banner",
      checkout_split_reverse: false,
      checkout_brand_accent: "indigo",
      checkout_brand_color: "#4f46e5",
      checkout_brand_secondary_color: "#ec4899",
      checkout_bg_color_light: "#f5f3ff",
      checkout_bg_color_dark: "#0f0d1a",
      checkout_surface_style: "mesh",
      checkout_card_style: "glass",
      checkout_card_width: "standard",
      checkout_density: "comfortable",
      checkout_corner_style: "soft",
      checkout_font_style: "sans",
      checkout_amount_emphasis: "hero",
      checkout_button_style: "gradient",
      checkout_button_pill: true,
      checkout_qr_dot_style: "rounded",
      checkout_qr_center_badge: "alipay",
      checkout_qr_frame_style: "accent",
      checkout_qr_fg_color: "#312e81",
      checkout_qr_size: "md",
      checkout_banner_align: "center",
      checkout_custom_css: null,
    },
  },
  {
    id: "cream-minimal",
    name: "暖调典雅",
    tag: "内容专栏",
    summary: "奶油展台 · 典雅衬线排印",
    previewSwatch: "#92400e",
    previewSecondary: "#c2410c",
    previewSurface: "#faf5ee",
    patch: {
      checkout_theme_mode: "light",
      checkout_desktop_layout: "showcase",
      checkout_split_reverse: false,
      checkout_brand_accent: "amber",
      checkout_brand_color: "#92400e",
      checkout_brand_secondary_color: "#b45309",
      checkout_bg_color_light: "#faf5ee",
      checkout_bg_color_dark: null,
      checkout_surface_style: "clean",
      checkout_card_style: "bordered",
      checkout_card_width: "standard",
      checkout_density: "spacious",
      checkout_corner_style: "soft",
      checkout_font_style: "serif",
      checkout_amount_emphasis: "standard",
      checkout_button_style: "soft",
      checkout_button_pill: false,
      checkout_qr_dot_style: "rounded",
      checkout_qr_center_badge: "none",
      checkout_qr_frame_style: "minimal",
      checkout_qr_fg_color: "#451a03",
      checkout_qr_size: "md",
      checkout_banner_align: "left",
      checkout_custom_css: null,
    },
  },
  {
    id: "focused-card",
    name: "纯粹双栏",
    tag: "极简商务",
    summary: "清晰描边卡 · 克制黑白灰",
    previewSwatch: "#18181b",
    previewSecondary: "#3f3f46",
    previewSurface: "#f4f4f5",
    patch: {
      checkout_theme_mode: "system",
      checkout_desktop_layout: "card",
      checkout_split_reverse: false,
      checkout_brand_accent: "default",
      checkout_brand_color: null,
      checkout_brand_secondary_color: null,
      checkout_bg_color_light: null,
      checkout_bg_color_dark: null,
      checkout_surface_style: "clean",
      checkout_card_style: "bordered",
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
      checkout_custom_css: null,
    },
  },
  {
    id: "minimal-split",
    name: "经典分屏",
    tag: "向后兼容",
    summary: "全屏 50/50 · 原版默认",
    previewSwatch: "#18181b",
    previewSecondary: "#27272a",
    previewSurface: "#fafafa",
    patch: {
      checkout_theme_mode: "system",
      checkout_desktop_layout: "split",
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
      checkout_custom_css: null,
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
  const setEnum = <T extends string>(
    key: keyof CheckoutThemeConfig,
    guard: (v: unknown) => v is T,
    label: string,
  ): string | null => {
    if (!(key in source) || source[key] === undefined) return null;
    if (!guard(source[key])) return `${label}取值无效。`;
    out[key] = source[key];
    return null;
  };
  const setBool = (key: keyof CheckoutThemeConfig, label: string): string | null => {
    if (!(key in source) || source[key] === undefined) return null;
    if (typeof source[key] !== "boolean") return `${label}必须为布尔值。`;
    out[key] = source[key];
    return null;
  };
  const setHex = (key: keyof CheckoutThemeConfig, label: string): string | null => {
    if (!(key in source) || source[key] === undefined) return null;
    const hex = normalizeCheckoutHexColor(source[key]);
    if (hex === undefined) return `${label}必须是 #RRGGBB 格式。`;
    out[key] = hex;
    return null;
  };
  const setText = (
    key: keyof CheckoutThemeConfig,
    maxLen: number,
    label: string,
  ): string | null => {
    if (!(key in source) || source[key] === undefined) return null;
    const normalized = normalizeCheckoutOptionalText(source[key], maxLen);
    if (normalized === undefined) return `${label}格式或长度无效（最多 ${maxLen} 字）。`;
    out[key] = normalized;
    return null;
  };

  const errors = [
    setEnum("checkout_theme_mode", isCheckoutThemeMode, "默认明暗主题"),
    setEnum("checkout_desktop_layout", isCheckoutDesktopLayout, "页面版式"),
    setBool("checkout_split_reverse", "分屏左右互换"),
    setEnum("checkout_brand_accent", isCheckoutBrandAccent, "预设主题色"),
    setHex("checkout_brand_color", "自定义品牌主色"),
    setHex("checkout_brand_secondary_color", "自定义渐变副色"),
    setHex("checkout_bg_color_light", "自定义浅色底色"),
    setHex("checkout_bg_color_dark", "自定义深色底色"),
    setEnum("checkout_surface_style", isCheckoutSurfaceStyle, "背景氛围"),
    setEnum("checkout_card_style", isCheckoutCardStyle, "卡片质感"),
    setEnum("checkout_card_width", isCheckoutCardWidth, "容器宽度"),
    setEnum("checkout_density", isCheckoutDensity, "留白密度"),
    setEnum("checkout_corner_style", isCheckoutCornerStyle, "圆角风格"),
    setEnum("checkout_font_style", isCheckoutFontStyle, "字体风格"),
    setEnum("checkout_amount_emphasis", isCheckoutAmountEmphasis, "金额强调风格"),
    setEnum("checkout_button_style", isCheckoutButtonStyle, "按钮风格"),
    setBool("checkout_button_pill", "胶囊按钮"),
    setEnum("checkout_logo_shape", isCheckoutLogoShape, "Logo 形状"),
    setEnum("checkout_qr_dot_style", isCheckoutQrDotStyle, "二维码码点"),
    setEnum("checkout_qr_center_badge", isCheckoutQrCenterBadge, "二维码中心角标"),
    setEnum("checkout_qr_frame_style", isCheckoutQrFrameStyle, "二维码外框"),
    setHex("checkout_qr_fg_color", "二维码前景色"),
    setEnum("checkout_qr_size", isCheckoutQrSize, "二维码尺寸"),
    setEnum("checkout_banner_height", isCheckoutBannerHeight, "横幅高度"),
    setEnum("checkout_banner_align", isCheckoutBannerAlign, "横幅对齐"),
    setEnum("checkout_locale", isCheckoutLocale, "默认语言"),
    setEnum("checkout_notice_tone", isCheckoutNoticeTone, "公告样式"),
    setBool("checkout_show_locale_toggle", "语言切换开关"),
    setBool("checkout_show_brand", "显示品牌名"),
    setBool("checkout_show_product_name", "显示商品名称"),
    setBool("checkout_show_merchant_order_no", "显示商家订单号"),
    setBool("checkout_show_countdown", "显示倒计时"),
    setBool("checkout_show_amount_adjustment", "显示尾数微调"),
    setBool("checkout_show_alipay_launch", "显示打开支付宝按钮"),
    setBool("checkout_show_theme_toggle", "显示主题切换按钮"),
    setBool("checkout_show_payment_instructions", "显示扫码指引"),
    setBool("checkout_show_expired_detail", "显示过期说明"),
    setBool("checkout_show_disputed_detail", "显示核实说明"),
    setBool("checkout_show_closed_detail", "显示关闭说明"),
    setText("checkout_subtitle", CHECKOUT_SUBTITLE_MAX_LENGTH, "品牌副标题"),
    setText("checkout_help_label", CHECKOUT_HELP_LABEL_MAX_LENGTH, "帮助链接文案"),
    setText("checkout_support_qr_label", CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH, "客服二维码标题"),
    setText("checkout_pay_heading", CHECKOUT_PAY_HEADING_MAX_LENGTH, "付款主标题"),
    setText("checkout_query_button_label", CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH, "查询按钮文案"),
    setText("checkout_footer_text", CHECKOUT_FOOTER_TEXT_MAX_LENGTH, "自定义页脚"),
    setText("checkout_payment_instructions", CHECKOUT_TEXT_MAX_LENGTH, "扫码指引文案"),
    setText("checkout_adjustment_hint", CHECKOUT_TEXT_MAX_LENGTH, "尾数微调说明"),
    setText("checkout_notice", CHECKOUT_TEXT_MAX_LENGTH, "公告文案"),
    setText("checkout_confirmed_detail", CHECKOUT_TEXT_MAX_LENGTH, "成功提示文案"),
    setText("checkout_expired_detail", CHECKOUT_TEXT_MAX_LENGTH, "过期提示文案"),
    setText("checkout_disputed_detail", CHECKOUT_TEXT_MAX_LENGTH, "核实提示文案"),
    setText("checkout_closed_detail", CHECKOUT_TEXT_MAX_LENGTH, "关闭提示文案"),
  ].filter((item): item is string => item !== null);

  if (errors.length > 0) {
    return { ok: false, error: errors[0]! };
  }

  if ("checkout_bg_blur" in source && source.checkout_bg_blur !== undefined) {
    if (!isCheckoutBgBlur(source.checkout_bg_blur)) {
      return { ok: false, error: "背景模糊度必须为 0–24 的整数。" };
    }
    out.checkout_bg_blur = source.checkout_bg_blur;
  }
  if ("checkout_bg_overlay" in source && source.checkout_bg_overlay !== undefined) {
    if (!isCheckoutBgOverlay(source.checkout_bg_overlay)) {
      return { ok: false, error: "背景遮罩深度必须为 0–80 的整数。" };
    }
    out.checkout_bg_overlay = source.checkout_bg_overlay;
  }
  if (
    "checkout_auto_return_seconds" in source &&
    source.checkout_auto_return_seconds !== undefined
  ) {
    if (!isCheckoutAutoReturnSeconds(source.checkout_auto_return_seconds)) {
      return { ok: false, error: "自动返回秒数无效（3–30 秒或留空）。" };
    }
    out.checkout_auto_return_seconds = source.checkout_auto_return_seconds;
  }
  if ("checkout_trust_badges" in source && source.checkout_trust_badges !== undefined) {
    const badges = normalizeCheckoutStringList(
      source.checkout_trust_badges,
      CHECKOUT_TRUST_BADGES_MAX_COUNT,
      CHECKOUT_TRUST_BADGE_MAX_LENGTH,
    );
    if (!badges) return { ok: false, error: "信任保障标签格式无效（最多 3 条）。" };
    out.checkout_trust_badges = badges;
  }
  if ("checkout_highlights" in source && source.checkout_highlights !== undefined) {
    const items = normalizeCheckoutStringList(
      source.checkout_highlights,
      CHECKOUT_HIGHLIGHTS_MAX_COUNT,
      CHECKOUT_HIGHLIGHT_MAX_LENGTH,
    );
    if (!items) return { ok: false, error: "权益/购买须知格式无效（最多 5 条）。" };
    out.checkout_highlights = items;
  }
  if ("checkout_faq" in source && source.checkout_faq !== undefined) {
    const faq = normalizeCheckoutFaqList(source.checkout_faq);
    if (!faq) return { ok: false, error: "常见问题 FAQ 格式无效（最多 4 条）。" };
    out.checkout_faq = faq;
  }
  if (
    "checkout_confirmed_guide" in source &&
    source.checkout_confirmed_guide !== undefined
  ) {
    const guide = normalizeCheckoutConfirmedGuide(source.checkout_confirmed_guide);
    if (guide === undefined) {
      return { ok: false, error: "付款成功引导卡格式无效（链接需为 HTTPS）。" };
    }
    out.checkout_confirmed_guide = guide;
  }
  if ("checkout_summary_blocks" in source && source.checkout_summary_blocks !== undefined) {
    const blocks = normalizeCheckoutBlockOrder(
      source.checkout_summary_blocks,
      CHECKOUT_SUMMARY_BLOCKS,
    );
    if (!blocks) return { ok: false, error: "左侧区块排序格式无效。" };
    out.checkout_summary_blocks = blocks;
  }
  if ("checkout_payment_blocks" in source && source.checkout_payment_blocks !== undefined) {
    const blocks = normalizeCheckoutBlockOrder(
      source.checkout_payment_blocks,
      CHECKOUT_PAYMENT_BLOCKS,
    );
    if (!blocks) return { ok: false, error: "付款区排序格式无效。" };
    out.checkout_payment_blocks = blocks;
  }

  if ("checkout_custom_css" in source && source.checkout_custom_css !== undefined) {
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
