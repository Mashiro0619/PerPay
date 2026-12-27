import {
  CHECKOUT_AMOUNT_EMPHASES,
  CHECKOUT_BANNER_ALIGN_LABELS,
  CHECKOUT_BANNER_ALIGNS,
  CHECKOUT_BANNER_HEIGHTS,
  CHECKOUT_BUTTON_STYLES,
  CHECKOUT_FOOTER_TEXT_MAX_LENGTH,
  CHECKOUT_NOTICE_TONES,
  CHECKOUT_PAY_HEADING_MAX_LENGTH,
  CHECKOUT_QR_CENTER_BADGES,
  CHECKOUT_QR_CENTER_BADGE_LABELS,
  CHECKOUT_QR_DOT_STYLES,
  CHECKOUT_QR_DOT_STYLE_LABELS,
  CHECKOUT_QR_FRAME_STYLES,
  CHECKOUT_QR_FRAME_STYLE_LABELS,
  CHECKOUT_QR_SIZES,
  CHECKOUT_QR_SIZE_LABELS,
  CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH,
  CHECKOUT_SUBTITLE_MAX_LENGTH,
  CHECKOUT_TEXT_MAX_LENGTH,
  type CheckoutButtonStyle,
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

type DockTextField =
  | "checkout_name"
  | "checkout_subtitle"
  | "checkout_pay_heading"
  | "checkout_notice"
  | "checkout_payment_instructions"
  | "checkout_query_button_label"
  | "checkout_footer_text";

type DockChoiceField =
  | "checkout_notice_tone"
  | "checkout_button_style"
  | "checkout_amount_emphasis"
  | "checkout_banner_height"
  | "checkout_banner_align"
  | "checkout_qr_dot_style"
  | "checkout_qr_center_badge"
  | "checkout_qr_frame_style"
  | "checkout_qr_size";

type DockInputSpec = {
  readonly field: DockTextField;
  readonly label: string;
  readonly placeholder: string;
  readonly maxLength: number;
  readonly width: string;
};

interface DockChoice {
  field: DockChoiceField;
  label: string;
  options: readonly string[];
  labels: Readonly<Record<string, string>>;
  inspectorLabel: string;
}

function choice<K extends DockChoiceField>(
  field: K,
  label: string,
  options: readonly SiteCheckoutDisplay[K][],
  labels: Readonly<Record<SiteCheckoutDisplay[K], string>>,
  inspectorLabel = label,
): DockChoice {
  return { field, label, options, labels, inspectorLabel };
}

export const qrChoices = [
  choice("checkout_qr_dot_style", "码点", CHECKOUT_QR_DOT_STYLES, CHECKOUT_QR_DOT_STYLE_LABELS, "码点样式"),
  choice("checkout_qr_center_badge", "中心图标", CHECKOUT_QR_CENTER_BADGES, CHECKOUT_QR_CENTER_BADGE_LABELS),
  choice("checkout_qr_frame_style", "边框", CHECKOUT_QR_FRAME_STYLES, CHECKOUT_QR_FRAME_STYLE_LABELS, "外框"),
  choice("checkout_qr_size", "二维码尺寸", CHECKOUT_QR_SIZES, CHECKOUT_QR_SIZE_LABELS, "尺寸"),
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
        maxLength: 40,
        width: "w-36",
      },
      {
        field: "checkout_subtitle",
        label: "快捷修改品牌副标题",
        placeholder: "副标题（可选）",
        maxLength: CHECKOUT_SUBTITLE_MAX_LENGTH,
        width: "w-40",
      },
    ],
  },
  banner: {
    title: "顶部横幅",
    tab: "assets",
    section: "assets",
    choices: [
      choice("checkout_banner_height", "横幅高度", CHECKOUT_BANNER_HEIGHTS, {
        sm: "紧凑", md: "标准", lg: "加高",
      }),
      choice("checkout_banner_align", "横幅对齐", CHECKOUT_BANNER_ALIGNS, CHECKOUT_BANNER_ALIGN_LABELS),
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
      maxLength: CHECKOUT_TEXT_MAX_LENGTH,
      width: "w-48",
    }],
    choices: [
      choice("checkout_notice_tone", "公告类型", CHECKOUT_NOTICE_TONES, {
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
      maxLength: CHECKOUT_PAY_HEADING_MAX_LENGTH,
      width: "w-44",
    }],
  },
  amount: {
    title: "应付金额区",
    tab: "style",
    section: "style_tokens",
    choices: [
      choice("checkout_amount_emphasis", "金额字号", CHECKOUT_AMOUNT_EMPHASES, {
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
      maxLength: CHECKOUT_TEXT_MAX_LENGTH,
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
      maxLength: CHECKOUT_QUERY_BUTTON_LABEL_MAX_LENGTH,
      width: "w-40",
    }],
    choices: [choice("checkout_button_style", "按钮样式", CHECKOUT_BUTTON_STYLES, BUTTON_STYLE_SHORT_LABELS)],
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
      maxLength: CHECKOUT_FOOTER_TEXT_MAX_LENGTH,
      width: "w-52",
    }],
  },
};
