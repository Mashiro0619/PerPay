import type { PublicCheckoutDisplay } from "../../../src/shared/checkout-display";
import type { ResolvedCheckoutLocale } from "../../../src/shared/checkout-i18n";

export type CheckoutStudioPreviewState =
  | "UNPAID"
  | "CONFIRMED"
  | "EXPIRED"
  | "DISPUTED"
  | "CLOSED";

export type CheckoutStudioTarget =
  | "brand"
  | "banner"
  | "notice"
  | "order_meta"
  | "breakdown"
  | "highlights"
  | "trust_badges"
  | "faq"
  | "pay_header"
  | "amount"
  | "qr"
  | "instructions"
  | "actions"
  | "confirmed_guide"
  | "footer";

export interface CheckoutStudioSampleOrder {
  readonly id: string;
  readonly label: string;
  readonly productName: string;
  readonly merchantOrderNo: string;
  readonly requestedAmountCents: number;
  readonly payableAmountCents: number;
  readonly hasReturnUrl: boolean;
}

export const CHECKOUT_STUDIO_SAMPLE_ORDERS: readonly CheckoutStudioSampleOrder[] =
  Object.freeze([
    {
      id: "standard",
      label: "标准订单 (¥99.01)",
      productName: "专业版年度订阅 · 自动开通",
      merchantOrderNo: "ORD-20260418-8842",
      requestedAmountCents: 9900,
      payableAmountCents: 9901,
      hasReturnUrl: true,
    },
    {
      id: "decrease",
      label: "减价订单 (¥79.99)",
      productName: "月度订阅",
      merchantOrderNo: "ORD-20260418-8042",
      requestedAmountCents: 8000,
      payableAmountCents: 7999,
      hasReturnUrl: true,
    },
    {
      id: "large",
      label: "大额订单 (¥12,800.03)",
      productName: "企业团队授权 · 50 席位年度版",
      merchantOrderNo: "ENT-20260418-0091",
      requestedAmountCents: 1_280_000,
      payableAmountCents: 1_280_003,
      hasReturnUrl: true,
    },
    {
      id: "long_title",
      label: "长标题原价单 (¥19.90)",
      productName: "AI API 算力充值包 · 100 万 Tokens 永不过期（支持高并发与多模型调用）",
      merchantOrderNo: "MCH20260418093142000018293471203948",
      requestedAmountCents: 1990,
      payableAmountCents: 1990,
      hasReturnUrl: false,
    },
  ]);

export interface CheckoutStudioPreviewPayload {
  readonly display: PublicCheckoutDisplay;
  readonly orderState: CheckoutStudioPreviewState;
  readonly theme: "light" | "dark";
  readonly locale: ResolvedCheckoutLocale;
  readonly sample: CheckoutStudioSampleOrder;
  readonly logoPngBase64: string | null;
  readonly assetUrls: {
    readonly banner: string | null;
    readonly background: string | null;
    readonly support_qr: string | null;
  };
  readonly activeTarget?: CheckoutStudioTarget | null;
  readonly interactiveHotspots?: boolean;
}

export type CheckoutStudioParentToIframeMessage = {
  readonly type: "perpay:studio-update";
  readonly payload: CheckoutStudioPreviewPayload;
};

export type CheckoutStudioIframeToParentMessage =
  | { readonly type: "perpay:studio-ready" }
  | { readonly type: "perpay:studio-select"; readonly target: CheckoutStudioTarget }
  | { readonly type: "perpay:studio-edit"; readonly target: CheckoutStudioTarget }
  | { readonly type: "perpay:studio-shortcut"; readonly shortcut: "undo" | "redo" | "save" };
