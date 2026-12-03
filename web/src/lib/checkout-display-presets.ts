import type { SitePolicy } from "@/api/client";
import {
  CHECKOUT_BRAND_ACCENT_LABELS,
  CHECKOUT_DESKTOP_LAYOUT_LABELS,
  DEFAULT_CHECKOUT_BRAND_ACCENT,
  DEFAULT_CHECKOUT_DESKTOP_LAYOUT,
  DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
  isCheckoutBrandAccent,
  isCheckoutDesktopLayout,
} from "../../../src/shared/checkout-display";
import {
  CHECKOUT_LOCALE_LABELS,
  DEFAULT_CHECKOUT_LOCALE,
  isCheckoutLocale,
} from "../../../src/shared/checkout-i18n";

export interface ApplyCheckoutDisplayOptions {
  readonly includeLogo: boolean;
  readonly includeIdentity: boolean;
}

export function normalizeCheckoutDisplay(
  display: SitePolicy["display"],
): SitePolicy["display"] {
  return {
    ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
    ...display,
  };
}

/**
 * Copies visual layout, toggles, and custom copy from a source display config
 * onto the current site's display config while preserving site-specific identity
 * fields (checkout_name, checkout_help_url, checkout_help_label) by default.
 */
export function applyCheckoutDisplayTemplate(
  current: SitePolicy["display"],
  source: SitePolicy["display"],
  options: ApplyCheckoutDisplayOptions,
): SitePolicy["display"] {
  const base = normalizeCheckoutDisplay(current);
  const template = normalizeCheckoutDisplay(source);
  return {
    ...template,
    checkout_logo_png_base64: options.includeLogo
      ? template.checkout_logo_png_base64
      : base.checkout_logo_png_base64,
    checkout_name: options.includeIdentity
      ? template.checkout_name
      : base.checkout_name,
    checkout_help_url: options.includeIdentity
      ? template.checkout_help_url
      : base.checkout_help_url,
    checkout_help_label: options.includeIdentity
      ? template.checkout_help_label
      : base.checkout_help_label,
  };
}

export function summarizeCheckoutDisplay(display: SitePolicy["display"]): {
  readonly layout: string;
  readonly accent: string;
  readonly locale: string;
  readonly hasLogo: boolean;
  readonly localeToggle: boolean;
  readonly autoReturn: string;
} {
  const normalized = normalizeCheckoutDisplay(display);
  const layoutKey = isCheckoutDesktopLayout(normalized.checkout_desktop_layout)
    ? normalized.checkout_desktop_layout
    : DEFAULT_CHECKOUT_DESKTOP_LAYOUT;
  const accentKey = isCheckoutBrandAccent(normalized.checkout_brand_accent)
    ? normalized.checkout_brand_accent
    : DEFAULT_CHECKOUT_BRAND_ACCENT;
  const localeKey = isCheckoutLocale(normalized.checkout_locale)
    ? normalized.checkout_locale
    : DEFAULT_CHECKOUT_LOCALE;
  return {
    layout: CHECKOUT_DESKTOP_LAYOUT_LABELS[layoutKey],
    accent: CHECKOUT_BRAND_ACCENT_LABELS[accentKey],
    locale: CHECKOUT_LOCALE_LABELS[localeKey],
    hasLogo: Boolean(normalized.checkout_logo_png_base64),
    localeToggle: normalized.checkout_show_locale_toggle === true,
    autoReturn:
      typeof normalized.checkout_auto_return_seconds === "number"
        ? `${normalized.checkout_auto_return_seconds} 秒`
        : "关闭",
  };
}
