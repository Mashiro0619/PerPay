import type { ChangeEvent } from "react";
import {
  CHECKOUT_BANNER_ALIGN_LABELS,
  CHECKOUT_FIELDS,
  CHECKOUT_QR_CENTER_BADGE_LABELS,
  CHECKOUT_QR_DOT_STYLE_LABELS,
  CHECKOUT_QR_FRAME_STYLE_LABELS,
  CHECKOUT_QR_SIZE_LABELS,
  type CheckoutButtonStyle,
  type CheckoutConfirmedGuide,
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import type { CheckoutStudioTarget } from "../../checkout/studio-preview-protocol";

export type StudioRailTab = "templates" | "layout" | "style" | "assets" | "content" | "code";

export const BUTTON_STYLE_SHORT_LABELS: Readonly<Record<CheckoutButtonStyle, string>> = {
  solid: "实色",
  gradient: "渐变",
  soft: "柔色",
  outline: "描边",
};

type Fields = typeof CHECKOUT_FIELDS;
type FieldsOfKind<Kind> = keyof {
  [K in keyof Fields as Fields[K]["kind"] extends Kind ? K : never]: unknown;
};
export type StudioDraftField = FieldsOfKind<"color" | "css">;
export type StudioTextField = FieldsOfKind<"text"> | "checkout_name" | "checkout_help_url";
type ChoiceField = FieldsOfKind<"choice">;
export type FlagField = FieldsOfKind<"flag"> | "checkout_show_product_name";

export function studioControls(
  display: SiteCheckoutDisplay,
  disabled: boolean,
  patch: (updates: Partial<SiteCheckoutDisplay>) => void,
) {
  return {
    text(field: StudioTextField, locked = false) {
      const maxLength = field === "checkout_name" ? 40
        : field === "checkout_help_url" ? undefined : CHECKOUT_FIELDS[field].limit;
      return {
        value: display[field] ?? "",
        maxLength,
        disabled: disabled || locked,
        onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
          const text = event.target.value;
          patch({ [field]: field === "checkout_name" ? text : text || null });
        },
      };
    },
    guide(key: keyof CheckoutConfirmedGuide, maxLength?: number) {
      const guide = display.checkout_confirmed_guide;
      return {
        value: guide?.[key] ?? "",
        disabled,
        maxLength,
        onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
          if (!guide) return;
          const text = event.target.value;
          patch({ checkout_confirmed_guide: { ...guide, [key]: key === "title" ? text : text || null } });
        },
      };
    },
    flag(field: FlagField) {
      return {
        checked: display[field],
        disabled,
        onCheckedChange: (checked: boolean) => patch({ [field]: checked }),
      };
    },
    choice<K extends ChoiceField>(
      field: K,
      labels: Readonly<Record<SiteCheckoutDisplay[K], string>>,
      afterChange?: () => void,
    ) {
      return {
        value: display[field],
        options: CHECKOUT_FIELDS[field].values,
        labels,
        disabled,
        onChange: (next: string) => {
          patch({ [field]: next });
          afterChange?.();
        },
      };
    },
  };
}

type DockInputSpec = {
  readonly field: StudioTextField;
  readonly label: string;
  readonly placeholder: string;
  readonly width: string;
};

interface DockChoice {
  field: ChoiceField;
  label: string;
  options: readonly string[];
  labels: Readonly<Record<string, string>>;
  inspectorLabel: string;
}

function choice<K extends ChoiceField>(
  field: K,
  label: string,
  labels: Readonly<Record<SiteCheckoutDisplay[K], string>>,
  inspectorLabel = label,
): DockChoice {
  return { field, label, options: CHECKOUT_FIELDS[field].values, labels, inspectorLabel };
}

export const qrChoices = [
  choice("checkout_qr_dot_style", "码点", CHECKOUT_QR_DOT_STYLE_LABELS, "码点样式"),
  choice("checkout_qr_center_badge", "中心图标", CHECKOUT_QR_CENTER_BADGE_LABELS),
  choice("checkout_qr_frame_style", "边框", CHECKOUT_QR_FRAME_STYLE_LABELS, "外框"),
  choice("checkout_qr_size", "二维码尺寸", CHECKOUT_QR_SIZE_LABELS, "尺寸"),
];

interface StudioTarget {
  title: string;
  tab: StudioRailTab;
  section: string;
  preferTop?: boolean;
  inputs?: DockInputSpec[];
  choices?: DockChoice[];
}

// Click reveals the inspector section. Double click edits inline whenever
// the target has quick controls, otherwise it opens the same inspector.
export const studioTargets: Readonly<Record<CheckoutStudioTarget, StudioTarget>> = {
  brand: {
    title: "品牌标识",
    tab: "content",
    section: "brand",
    inputs: [
      {
        field: "checkout_name",
        label: "快捷修改收银台品牌名",
        placeholder: "收银台品牌名",
        width: "w-36",
      },
      {
        field: "checkout_subtitle",
        label: "快捷修改品牌副标题",
        placeholder: "副标题（可选）",
        width: "w-40",
      },
    ],
  },
  banner: {
    title: "顶部横幅",
    tab: "assets",
    section: "assets",
    choices: [
      choice("checkout_banner_height", "横幅高度", {
        sm: "紧凑", md: "标准", lg: "加高",
      }),
      choice("checkout_banner_align", "横幅对齐", CHECKOUT_BANNER_ALIGN_LABELS),
    ],
  },
  notice: {
    title: "顶部公告",
    tab: "content",
    section: "notice",
    inputs: [{
      field: "checkout_notice",
      label: "快捷修改公告文案",
      placeholder: "填写公告",
      width: "w-48",
    }],
    choices: [
      choice("checkout_notice_tone", "公告类型", {
        info: "提示", warning: "提醒", danger: "警告", success: "优惠",
      }),
    ],
  },
  order_meta: { title: "商品与订单号", tab: "content", section: "order_meta", preferTop: true },
  breakdown: { title: "金额明细", tab: "content", section: "order_meta", preferTop: true },
  highlights: { title: "权益与购买须知", tab: "content", section: "highlights", preferTop: true },
  trust_badges: { title: "信任标签", tab: "content", section: "trust_badges", preferTop: true },
  faq: { title: "常见问题", tab: "content", section: "faq", preferTop: true },
  pay_header: {
    title: "付款主标题",
    tab: "content",
    section: "payment_copy",
    inputs: [{
      field: "checkout_pay_heading",
      label: "快捷修改付款主标题",
      placeholder: "支付宝付款",
      width: "w-44",
    }],
  },
  amount: {
    title: "应付金额区",
    tab: "style",
    section: "style_tokens",
    choices: [
      choice("checkout_amount_emphasis", "金额字号", {
        standard: "常规字号", hero: "大号字体",
      }),
    ],
  },
  qr: { title: "付款二维码", tab: "style", section: "qr", choices: qrChoices },
  instructions: {
    title: "扫码指引",
    tab: "content",
    section: "payment_copy",
    preferTop: true,
    inputs: [{
      field: "checkout_payment_instructions",
      label: "快捷修改扫码指引",
      placeholder: "可使用 {amount} 插入金额",
      width: "w-56",
    }],
  },
  actions: {
    title: "底部操作按钮",
    tab: "content",
    section: "payment_copy",
    preferTop: true,
    inputs: [{
      field: "checkout_query_button_label",
      label: "快捷修改查询按钮文案",
      placeholder: "我已付款，查询状态",
      width: "w-40",
    }],
    choices: [choice("checkout_button_style", "按钮样式", BUTTON_STYLE_SHORT_LABELS)],
  },
  confirmed_guide: { title: "付款成功引导卡", tab: "content", section: "terminal" },
  footer: {
    title: "页脚与客服链接",
    tab: "content",
    section: "brand",
    preferTop: true,
    inputs: [{
      field: "checkout_footer_text",
      label: "快捷修改页脚文字",
      placeholder: "填写页脚文字",
      width: "w-52",
    }],
  },
};
