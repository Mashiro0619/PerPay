import {
  DEFAULT_CHECKOUT_PAYMENT_BLOCKS,
  DEFAULT_CHECKOUT_SUMMARY_BLOCKS,
  DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";

export function normalizeSiteDisplay(
  raw: Partial<SiteCheckoutDisplay> &
    Pick<
      SiteCheckoutDisplay,
      "checkout_name" | "checkout_help_url" | "checkout_show_product_name"
    >,
): SiteCheckoutDisplay {
  return {
    ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
    ...raw,
    checkout_trust_badges: Array.isArray(raw.checkout_trust_badges)
      ? [...raw.checkout_trust_badges]
      : [...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS.checkout_trust_badges],
    checkout_highlights: Array.isArray(raw.checkout_highlights)
      ? [...raw.checkout_highlights]
      : [...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS.checkout_highlights],
    checkout_faq: Array.isArray(raw.checkout_faq)
      ? raw.checkout_faq.map((item) => ({ q: item.q, a: item.a }))
      : [],
    checkout_confirmed_guide: raw.checkout_confirmed_guide
      ? { ...raw.checkout_confirmed_guide }
      : null,
    checkout_summary_blocks: Array.isArray(raw.checkout_summary_blocks)
      ? [...raw.checkout_summary_blocks]
      : [...DEFAULT_CHECKOUT_SUMMARY_BLOCKS],
    checkout_payment_blocks: Array.isArray(raw.checkout_payment_blocks)
      ? [...raw.checkout_payment_blocks]
      : [...DEFAULT_CHECKOUT_PAYMENT_BLOCKS],
  };
}
