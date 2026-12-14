import {
  checkoutLogoVersion,
  isCheckoutLogoVersion,
} from "./checkout-logo.ts";
import {
  DEFAULT_CHECKOUT_LOCALE,
  isCheckoutLocale,
  type CheckoutLocale,
} from "./checkout-i18n.ts";

export const CHECKOUT_HELP_LABEL_MAX_LENGTH = 24;
export const CHECKOUT_TEXT_MAX_LENGTH = 200;
export const CHECKOUT_TEXT_PATTERN =
  /^[^\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]+$/u;

export const CHECKOUT_AUTO_RETURN_MIN_SECONDS = 3;
export const CHECKOUT_AUTO_RETURN_MAX_SECONDS = 30;
export const DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS: number | null = null;
export const CHECKOUT_AUTO_RETURN_PRESETS = [3, 5, 10] as const;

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

export const CHECKOUT_DESKTOP_LAYOUTS = ["split", "card", "compact"] as const;
export type CheckoutDesktopLayout = (typeof CHECKOUT_DESKTOP_LAYOUTS)[number];
export const DEFAULT_CHECKOUT_DESKTOP_LAYOUT: CheckoutDesktopLayout = "split";

export const CHECKOUT_DESKTOP_LAYOUT_LABELS: Readonly<
  Record<CheckoutDesktopLayout, string>
> = Object.freeze({
  split: "全屏分屏",
  card: "聚焦双栏卡",
  compact: "居中单栏",
});

export function isCheckoutDesktopLayout(
  value: unknown,
): value is CheckoutDesktopLayout {
  return (
    typeof value === "string" &&
    (CHECKOUT_DESKTOP_LAYOUTS as readonly string[]).includes(value)
  );
}

export const DEFAULT_CHECKOUT_HELP_LABEL = "商家帮助" as const;

export const DEFAULT_CHECKOUT_COPY = Object.freeze({
  paymentInstructionsDesktop:
    "打开支付宝“扫一扫”，严格按 {amount} 付款，切勿修改金额。",
  expiredDetail:
    "如已完成付款，请点击“刷新付款状态”；若仍未确认，请联系商家，勿重复付款。",
  disputedDetail: "请勿重复付款，联系商家核对付款记录即可。",
  closedDetail: "该订单已关闭，请勿继续付款。",
  notFoundDetail: "链接已失效或不完整，请向商家获取新链接。",
});

export interface SiteCheckoutDisplayDefaults {
  readonly checkout_desktop_layout: CheckoutDesktopLayout;
  readonly checkout_brand_accent: CheckoutBrandAccent;
  readonly checkout_logo_png_base64: string | null;
  readonly checkout_locale: CheckoutLocale;
  readonly checkout_show_locale_toggle: boolean;
  readonly checkout_auto_return_seconds: number | null;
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
  readonly checkout_confirmed_detail: string | null;
  readonly checkout_expired_detail: string | null;
  readonly checkout_disputed_detail: string | null;
  readonly checkout_closed_detail: string | null;
}

export const DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS: SiteCheckoutDisplayDefaults =
  Object.freeze({
    checkout_desktop_layout: DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
    checkout_brand_accent: DEFAULT_CHECKOUT_BRAND_ACCENT,
    checkout_logo_png_base64: null,
    checkout_locale: DEFAULT_CHECKOUT_LOCALE,
    checkout_show_locale_toggle: false,
    checkout_auto_return_seconds: DEFAULT_CHECKOUT_AUTO_RETURN_SECONDS,
    checkout_help_label: null,
    checkout_show_brand: true,
    checkout_show_merchant_order_no: true,
    checkout_show_countdown: true,
    checkout_show_amount_adjustment: true,
    checkout_show_alipay_launch: true,
    checkout_show_theme_toggle: true,
    checkout_show_payment_instructions: true,
    checkout_show_expired_detail: true,
    checkout_show_disputed_detail: true,
    checkout_show_closed_detail: true,
    checkout_payment_instructions: null,
    checkout_adjustment_hint: null,
    checkout_notice: null,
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

export interface PublicCheckoutDisplay {
  readonly desktop_layout?: CheckoutDesktopLayout;
  readonly brand_accent?: CheckoutBrandAccent;
  readonly logo_version?: string | null;
  readonly locale?: CheckoutLocale;
  readonly show_locale_toggle?: boolean;
  readonly auto_return_seconds?: number | null;
  readonly name: string;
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
  readonly confirmed_detail?: string | null;
  readonly expired_detail?: string | null;
  readonly disputed_detail?: string | null;
  readonly closed_detail?: string | null;
}

export interface ResolvedCheckoutDisplay {
  readonly desktop_layout: CheckoutDesktopLayout;
  readonly brand_accent: CheckoutBrandAccent;
  readonly logo_version: string | null;
  readonly locale: CheckoutLocale;
  readonly show_locale_toggle: boolean;
  readonly auto_return_seconds: number | null;
  readonly name: string;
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

export function formatCheckoutTemplate(
  template: string,
  variables: { readonly amount?: string; readonly offset?: string },
): string {
  let result = template;
  if (variables.amount !== undefined) {
    result = result.replaceAll("{amount}", variables.amount);
  }
  if (variables.offset !== undefined) {
    // Old examples prefixed the token with a literal plus for surcharge-only orders.
    if (/^[-−]/u.test(variables.offset)) {
      result = result.replace(/[+＋][ \t]*(?=\{offset\})/gu, "");
    }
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
  return {
    desktop_layout: isCheckoutDesktopLayout(display?.desktop_layout)
      ? display.desktop_layout
      : DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
    brand_accent: isCheckoutBrandAccent(display?.brand_accent)
      ? display.brand_accent
      : DEFAULT_CHECKOUT_BRAND_ACCENT,
    logo_version: isCheckoutLogoVersion(display?.logo_version)
      ? display.logo_version
      : null,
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
    show_theme_toggle: display?.show_theme_toggle ?? true,
    show_payment_instructions: display?.show_payment_instructions ?? true,
    show_expired_detail: display?.show_expired_detail ?? true,
    show_disputed_detail: display?.show_disputed_detail ?? true,
    show_closed_detail: display?.show_closed_detail ?? true,
    payment_instructions: display?.payment_instructions ?? null,
    adjustment_hint: display?.adjustment_hint ?? null,
    notice: display?.notice ?? null,
    confirmed_detail: display?.confirmed_detail ?? null,
    expired_detail: display?.expired_detail ?? null,
    disputed_detail: display?.disputed_detail ?? null,
    closed_detail: display?.closed_detail ?? null,
  };
}

export function siteDisplayToPublic(
  display: SiteCheckoutDisplay,
): PublicCheckoutDisplay {
  return {
    desktop_layout: display.checkout_desktop_layout,
    brand_accent: display.checkout_brand_accent,
    logo_version: display.checkout_logo_png_base64
      ? checkoutLogoVersion(display.checkout_logo_png_base64)
      : null,
    locale: display.checkout_locale,
    show_locale_toggle: display.checkout_show_locale_toggle,
    auto_return_seconds: display.checkout_auto_return_seconds,
    name: display.checkout_name,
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
