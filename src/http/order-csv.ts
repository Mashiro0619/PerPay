// SPDX-License-Identifier: MIT
import { ORDER_ORIGIN_LABEL, type OrderOrigin } from "../shared/order-origin.ts";

export interface OrderCsvOptions {
  readonly includeWebsite: boolean;
  readonly includeAccount: boolean;
  readonly limit: number;
}

export function csvCell(value: string): string {
  // Spreadsheet programs may interpret formulas even after leading whitespace.
  const safe = /^[\s\u0000-\u001f]*[=+@-]|^[\t\r\n]/u.test(value)
    ? "'" + value
    : value;
  return '"' + safe.replaceAll('"', '""') + '"';
}
function cents(value: unknown): bigint | "" {
  return value === null ? "" : BigInt(value as bigint | number);
}
function orderCell(value: string | bigint): string {
  if (typeof value === "string") return csvCell(value);
  // Format only integer amounts here. Untrusted strings keep formula protection.
  const absolute = value < 0n ? -value : value;
  return `"${value < 0n ? "-" : ""}${absolute / 100n}.${String(absolute % 100n).padStart(2, "0")}"`;
}
function timestamp(value: unknown): string {
  return value === null
    ? ""
    : new Date(Number(value) + 8 * 3_600_000)
        .toISOString()
        .replace("T", " ")
        .replace(".000Z", " +08:00")
        .replace(/Z$/, " +08:00");
}

export function renderOrderCsv(
  rows: readonly Record<string, unknown>[],
  { includeWebsite, includeAccount, limit }: OrderCsvOptions,
): string | null {
  const count = Number(rows[0]?.export_count ?? rows.length);
  if (count > limit) return null;
  if (count !== rows.length) throw new Error("incomplete order export");
  const header = [
    "商户订单号（业务网站）",
    "内部订单编号（PerPay）",
    "商品",
    "下单金额（元）",
    "应付金额（元）",
    "实收金额（元）",
    "币种",
    "付款状态",
    "收银台状态",
    "创建时间（北京时间）",
    "PerPay 确认时间",
    ...(includeWebsite ? ["业务网站 ID", "业务网站名称"] : []),
    ...(includeAccount ? ["收款账号 ID", "收款账号名称"] : []),
    "订单来源",
    "调价金额（元）",
    "实收差额（元）",
  ];
  const payment: Record<string, string> = {
    UNPAID: "未付款",
    CONFIRMED: "收款已确认",
    DISPUTED: "收款有争议",
  };
  const lifecycle: Record<string, string> = {
    OPEN: "开放中",
    CLOSED: "已关闭",
    EXPIRED: "已过期",
  };
  return (
    "\uFEFF" +
    [
      header,
      ...rows.map((row) => [
        String(row.merchant_order_no),
        String(row.order_id),
        String(row.product_name),
        cents(row.requested_amount_cents),
        cents(row.payable_amount_cents),
        cents(row.received_amount_cents),
        String(row.currency),
        payment[String(row.payment_status)]!,
        lifecycle[String(row.checkout_status)]!,
        timestamp(row.created_at),
        timestamp(row.confirmed_at),
        ...(includeWebsite ? [String(row.api_client_id), String(row.site_name ?? "")] : []),
        ...(includeAccount ? [String(row.alipay_account_id ?? ""), String(row.alipay_account_name ?? "")] : []),
        ORDER_ORIGIN_LABEL[row.order_origin as OrderOrigin],
        cents(row.adjustment_cents),
        cents(row.difference_cents),
      ]),
    ]
      .map((row) => row.map(orderCell).join(","))
      .join("\r\n") +
    "\r\n"
  );
}
