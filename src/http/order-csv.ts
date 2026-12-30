// SPDX-License-Identifier: MIT
import { ORDER_ORIGIN_LABEL } from "../shared/order-origin.ts";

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
  return '"' + (safe.includes('"') ? safe.replaceAll('"', '""') : safe) + '"';
}

function cents(value: unknown): bigint | "" {
  return value === null ? "" : BigInt(value as bigint | number);
}

function label(labels: Readonly<Record<string, string>>, key: unknown): string {
  const value = labels[String(key)];
  if (typeof value !== "string") throw new TypeError("unknown order export label");
  return value;
}

function orderCell(value: string | bigint): string {
  if (typeof value === "string") return csvCell(value);
  // Format only integer amounts here. Untrusted strings keep formula protection.
  const digits = String(value < 0n ? -value : value).padStart(3, "0");
  return `"${value < 0n ? "-" : ""}${digits.slice(0, -2)}.${digits.slice(-2)}"`;
}

function timestamp(value: unknown): string {
  if (value === null) return "";
  const iso = new Date(Number(value) + 8 * 3_600_000).toISOString();
  const local = iso.slice(0, iso.endsWith(".000Z") ? -5 : -1);
  return local.replace("T", " ") + " +08:00";
}

type OrderRow = Record<string, unknown>;
type Column = [title: string, read: (row: OrderRow) => string | bigint];

export function renderOrderCsv(
  rows: readonly OrderRow[],
  { includeWebsite, includeAccount, limit }: OrderCsvOptions,
): string | null {
  const count = Number(rows[0]?.export_count ?? rows.length);
  if (count > limit) return null;
  if (count !== rows.length) throw new Error("incomplete order export");

  const payment = {
    UNPAID: "未付款",
    CONFIRMED: "收款已确认",
    DISPUTED: "收款有争议",
  };
  const lifecycle = {
    OPEN: "开放中",
    CLOSED: "已关闭",
    EXPIRED: "已过期",
  };
  const columns: Column[] = [
    ["商户订单号（业务网站）", row => String(row.merchant_order_no)],
    ["内部订单编号（PerPay）", row => String(row.order_id)],
    ["商品", row => String(row.product_name)],
    ["下单金额（元）", row => cents(row.requested_amount_cents)],
    ["应付金额（元）", row => cents(row.payable_amount_cents)],
    ["实收金额（元）", row => cents(row.received_amount_cents)],
    ["币种", row => String(row.currency)],
    ["付款状态", row => label(payment, row.payment_status)],
    ["收银台状态", row => label(lifecycle, row.checkout_status)],
    ["创建时间（北京时间）", row => timestamp(row.created_at)],
    ["PerPay 确认时间", row => timestamp(row.confirmed_at)],
  ];
  if (includeWebsite) columns.push(
    ["业务网站 ID", row => String(row.api_client_id)],
    ["业务网站名称", row => String(row.site_name ?? "")],
  );
  if (includeAccount) columns.push(
    ["收款账号 ID", row => String(row.alipay_account_id ?? "")],
    ["收款账号名称", row => String(row.alipay_account_name ?? "")],
  );
  columns.push(
    ["订单来源", row => label(ORDER_ORIGIN_LABEL, row.order_origin)],
    ["调价金额（元）", row => cents(row.adjustment_cents)],
    ["实收差额（元）", row => cents(row.difference_cents)],
  );

  const lines = [columns.map(([title]) => csvCell(title)).join(",")];
  for (const row of rows) {
    lines.push(columns.map(([, read]) => orderCell(read(row))).join(","));
  }
  return "\uFEFF" + lines.join("\r\n") + "\r\n";
}
