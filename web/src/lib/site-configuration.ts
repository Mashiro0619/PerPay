import type { SiteConfiguration, SitePolicy } from "@/api/client";
import {
  CHECKOUT_BRAND_ACCENT_LABELS,
  CHECKOUT_DESKTOP_LAYOUT_LABELS,
  isCheckoutBrandAccent,
  isCheckoutDesktopLayout,
} from "../../../src/shared/checkout-display";
import { CHECKOUT_LOCALE_LABELS, isCheckoutLocale } from "../../../src/shared/checkout-i18n";
import { checkoutLogoVersion } from "../../../src/shared/checkout-logo";
import { siteTimeoutSeconds } from "./site-timeout";
import type { SiteCollection } from "./alipay-accounts";

// A single group keeps unrelated remote fields. The tabbed editor owns all
// groups, so its merge must retain changes made in any of its tabs.
const fields = [
  ["basic", "name", "业务网站名称"],
  ["basic", "accepting_orders", "允许新订单"],
  ["collection", "collection", "收款账号与分配方式"],
  ["orders", "policy.orders.order_ttl_seconds", "收银台有效期（秒）"],
  ["orders", "policy.orders.allow_zero_amount_offset", "允许原价起"],
  ["orders", "policy.orders.amount_offset_direction", "金额微调方向"],
  ["orders", "policy.orders.amount_offset_maximum_cents", "最大微调金额（分）"],
  ["orders", "policy.orders.amount_reuse_cooldown_seconds", "同金额冷却时长（秒）"],
  ["orders", "policy.orders.pending_order_limit", "待付款订单上限（笔）"],
  ["integration", "notifications_enabled", "开启通知"],
  ["integration", "notification_origin", "通知域名"],
  ["integration", "return_origin", "返回域名"],
  ["integration", "policy.notification_delivery.timeout_milliseconds", "通知超时（秒）"],
  ["integration", "policy.notification_delivery.maximum_attempts", "最多发送次数（次）"],
  ["integration", "policy.notification_delivery.retry_base_seconds", "首次重试间隔（秒）"],
  ["integration", "policy.notification_delivery.retry_maximum_seconds", "最大重试间隔（秒）"],
  ["display", "policy.display.checkout_desktop_layout", "桌面端版式"],
  ["display", "policy.display.checkout_brand_accent", "品牌强调色"],
  ["display", "policy.display.checkout_logo_png_base64", "商户 Logo"],
  ["display", "policy.display.checkout_locale", "收银台语言"],
  ["display", "policy.display.checkout_show_locale_toggle", "显示顶部语言切换"],
  ["display", "policy.display.checkout_auto_return_seconds", "付款成功自动返回（秒）"],
  ["display", "policy.display.checkout_name", "收银台名称"],
  ["display", "policy.display.checkout_help_url", "帮助链接"],
  ["display", "policy.display.checkout_help_label", "帮助链接文案"],
  ["display", "policy.display.checkout_show_brand", "显示顶部品牌与名称"],
  ["display", "policy.display.checkout_show_product_name", "显示商品名称"],
  ["display", "policy.display.checkout_show_merchant_order_no", "显示商家订单号"],
  ["display", "policy.display.checkout_show_countdown", "显示剩余支付倒计时"],
  ["display", "policy.display.checkout_show_amount_adjustment", "显示金额微调明细"],
  ["display", "policy.display.checkout_show_alipay_launch", "显示“打开支付宝”按钮"],
  ["display", "policy.display.checkout_show_theme_toggle", "显示顶部外观切换"],
  ["display", "policy.display.checkout_show_payment_instructions", "显示待付款指引文案"],
  ["display", "policy.display.checkout_show_expired_detail", "显示付款时间已过说明"],
  ["display", "policy.display.checkout_show_disputed_detail", "显示付款待商家核实说明"],
  ["display", "policy.display.checkout_show_closed_detail", "显示订单已关闭说明"],
  ["display", "policy.display.checkout_payment_instructions", "待付款指引文案"],
  ["display", "policy.display.checkout_adjustment_hint", "金额微调提示文案"],
  ["display", "policy.display.checkout_notice", "收银台自定义公告"],
  ["display", "policy.display.checkout_confirmed_detail", "付款成功说明"],
  ["display", "policy.display.checkout_expired_detail", "付款时间已过说明"],
  ["display", "policy.display.checkout_disputed_detail", "付款待商家核实说明"],
  ["display", "policy.display.checkout_closed_detail", "订单已关闭说明"],
] as const;

type FieldPath = (typeof fields)[number][1];
type FieldValue = string | number | boolean | null | SiteCollection | undefined;
export type SiteFieldConflict = {
  path: FieldPath;
  label: string;
  before: FieldValue;
  local: FieldValue;
  remote: FieldValue;
  format?: (value: FieldValue) => string;
};
export type SiteConflictChoices = Partial<Record<FieldPath, "local" | "remote">>;

function fieldLocation(configuration: object, path: FieldPath) {
  const parts = path.split(".");
  const key = parts.pop()!;
  let target = configuration as unknown as Record<string, unknown>;
  for (const part of parts) target = target[part] as Record<string, unknown>;
  return { target, key };
}

function read(configuration: object, path: FieldPath): FieldValue {
  const { target, key } = fieldLocation(configuration, path);
  return target[key] as FieldValue;
}

const ALLOW_ZERO_OFFSET_PATH: FieldPath = "policy.orders.allow_zero_amount_offset";
const MAX_OFFSET_PATH: FieldPath = "policy.orders.amount_offset_maximum_cents";

function conflictFieldFormatter(path: FieldPath): ((value: FieldValue) => string) | undefined {
  switch (path) {
    case "policy.orders.amount_offset_direction":
      return (value) => value === "DECREASE" ? "降价" : "加价";
    case "policy.notification_delivery.timeout_milliseconds":
      return (value) => typeof value === "number" ? siteTimeoutSeconds(value) : siteFieldValue(value);
    case "policy.display.checkout_desktop_layout":
      return (value) => isCheckoutDesktopLayout(value) ? CHECKOUT_DESKTOP_LAYOUT_LABELS[value] : siteFieldValue(value);
    case "policy.display.checkout_brand_accent":
      return (value) => isCheckoutBrandAccent(value) ? CHECKOUT_BRAND_ACCENT_LABELS[value] : siteFieldValue(value);
    case "policy.display.checkout_locale":
      return (value) => isCheckoutLocale(value) ? CHECKOUT_LOCALE_LABELS[value] : siteFieldValue(value);
    case "policy.display.checkout_logo_png_base64":
      return (value) => typeof value === "string" && value ? `自定义 Logo（${checkoutLogoVersion(value)}）` : "默认图标";
    case "policy.display.checkout_auto_return_seconds":
      return (value) => typeof value === "number" ? `${value} 秒` : "关闭";
    default:
      return undefined;
  }
}

function mergeFields<Configuration extends object>(
  base: Configuration,
  draft: Configuration,
  remote: Configuration,
  selectedFields: ReadonlyArray<(typeof fields)[number]>,
) {
  const configuration = structuredClone(remote);
  const conflicts: SiteFieldConflict[] = [];
  for (const [, path, label] of selectedFields) {
    const before = read(base, path), local = read(draft, path), latest = read(remote, path);
    if (JSON.stringify(local) === JSON.stringify(before)) continue;
    if (JSON.stringify(latest) !== JSON.stringify(before) && JSON.stringify(latest) !== JSON.stringify(local)) {
      const format = conflictFieldFormatter(path);
      conflicts.push({ path, label, before, local, remote: latest, ...(format ? { format } : {}) });
      continue;
    }
    const { target, key } = fieldLocation(configuration, path);
    target[key] = local;
  }
  const hasOrderOffsetFields =
    selectedFields.some(([, path]) => path === ALLOW_ZERO_OFFSET_PATH) &&
    selectedFields.some(([, path]) => path === MAX_OFFSET_PATH);
  if (
    hasOrderOffsetFields &&
    read(configuration, ALLOW_ZERO_OFFSET_PATH) === false &&
    read(configuration, MAX_OFFSET_PATH) === 0
  ) {
    for (const path of [ALLOW_ZERO_OFFSET_PATH, MAX_OFFSET_PATH] as const) {
      if (conflicts.some(conflict => conflict.path === path)) continue;
      const spec = selectedFields.find(([, fieldPath]) => fieldPath === path);
      if (!spec) continue;
      const before = read(base, path), local = read(draft, path), latest = read(remote, path);
      if (JSON.stringify(local) !== JSON.stringify(latest)) {
        conflicts.push({ path, label: spec[2], before, local, remote: latest });
      }
    }
  }
  return { configuration, conflicts };
}

export function mergeSiteConfiguration(
  base: SiteConfiguration,
  draft: SiteConfiguration,
  remote: SiteConfiguration,
  section: string,
) {
  return mergeFields(base, draft, remote, fields.filter(([group]) => section === "all" || section === group));
}

export function mergeSitePolicy(base: SitePolicy, draft: SitePolicy, remote: SitePolicy) {
  // Template tabs share one draft, so retain local changes from every policy group.
  const merged = mergeFields(
    { policy: base }, { policy: draft }, { policy: remote },
    fields.filter(([, path]) => path.startsWith("policy.")),
  );
  return { policy: merged.configuration.policy, conflicts: merged.conflicts };
}

function resolveFieldConflicts<Configuration extends object>(
  configuration: Configuration,
  conflicts: SiteFieldConflict[],
  choices: SiteConflictChoices,
): Configuration | null {
  if (conflicts.some(conflict => !choices[conflict.path])) return null;
  const resolved = structuredClone(configuration);
  for (const conflict of conflicts) {
    const { target, key } = fieldLocation(resolved, conflict.path);
    target[key] = choices[conflict.path] === "local" ? conflict.local : conflict.remote;
  }
  return resolved;
}

export function resolveSiteConflicts(
  configuration: SiteConfiguration,
  conflicts: SiteFieldConflict[],
  choices: SiteConflictChoices,
): SiteConfiguration | null {
  return resolveFieldConflicts(configuration, conflicts, choices);
}

export function resolveSitePolicyConflicts(
  policy: SitePolicy,
  conflicts: SiteFieldConflict[],
  choices: SiteConflictChoices,
): SitePolicy | null {
  return resolveFieldConflicts({ policy }, conflicts, choices)?.policy ?? null;
}

export function siteFieldValue(value: FieldValue): string {
  if (value === null || value === undefined || value === "") return "未设置";
  if (typeof value === "boolean") return value ? "开启" : "关闭";
  if (typeof value === "object") return ({ FIXED: "指定账号", RANDOM: "随机分配", WEIGHTED: "按权重分配" }[value.mode]) + "：" + value.accounts.map(account => account.account_id + (value.mode === "WEIGHTED" ? "（权重 " + account.weight + "）" : "")).join("、");
  return String(value);
}
