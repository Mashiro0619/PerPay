import type { AdminOrderDetail, AlipayAccount, ReconciliationLedgerEntry, RuntimeSettings, Site } from "../src/api/client";

export const alipayAccount: AlipayAccount = {
  id: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa", revision: 1, name: "默认收款账号", enabled: true,
  code_payload: "https://qr.alipay.com/test-fixture", environment: "PRODUCTION", app_id: "test-app-id",
  platform_public_key: "synthetic-saved-alipay-public-key", provider_account_key: "synthetic-provider", configured: true,
  application_public_key: "synthetic-application-public-key", application_key_fingerprint: "a".repeat(64), pending_application_key: null,
  sites: [], deletable: true, last_check: null, created_at: "2026-10-29T00:00:00.000Z", updated_at: "2026-10-29T00:00:00.000Z",
};

export const orderId = "11111111-1111-4111-8111-111111111111";
export const ledgerId = "22222222-2222-4222-8222-222222222222";
export const settings: RuntimeSettings = {
  collection_policy: { revision: 3, timeout_milliseconds: 8000, scan_interval_seconds: 60, active_scan_interval_seconds: 8, minimum_scan_interval_seconds: 8, safety_lag_seconds: 10, maximum_success_age_seconds: 300 },
  admin_access: { enabled: false, cidrs: [] },
  revision: 3, payment_revision: 1, updated_at: "2026-09-06T00:00:00.000Z",
  advanced: { checkout_key_rotation_days: 90, checkout_terminal_observation_seconds: 86400 },
  backup: { interval_seconds: 86400, keep_count: 7 },
  display: { system_name: "PerPay", checkout_not_found_detail: null, dashboard_chart_type: "AREA" },
};

export const order: AdminOrderDetail = {
  checkout_available: true,
  order_origin: "NATIVE",
  order_id: orderId, api_client_id: "default", merchant_order_no: "test-merchant-order", requested_amount_cents: 100,
  payable_amount_cents: 101, received_amount_cents: null, currency: "CNY", product_name: "测试商品", note: null,
  checkout: { status: "OPEN", expires_at: "2026-09-06T01:00:00.000Z", closed_at: null },
  payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null }, refund: { status: "NONE" },
  eligible_from: "2026-09-06T00:00:00.000Z", notification: { notify_url: null }, latest_notification: null,
  events: [], reconciliation: { matches: [], exceptions: [] },
  refund_mark: { marked: false, version: 0, note: null, updated_at: null, updated_by: null }, refund_mark_history: [],
  created_at: "2026-09-06T00:00:00.000Z", updated_at: "2026-09-06T00:00:00.000Z", version: 1,
};

export const ledger: ReconciliationLedgerEntry = {
  ledger_entry_id: ledgerId, external_event_id: "test-event", semantic_fingerprint: "a".repeat(64),
  occurred_at: "2026-09-06T00:01:00.000Z", occurred_at_precision_milliseconds: 1000, occurred_at_interval_end_exclusive: "2026-09-06T00:01:01.000Z",
  amount_cents: 101, direction: "CREDIT", currency: "CNY", provider_order_no: "test-provider-order", merchant_order_no: null,
  memo: null, other_account: null, state: "UNALLOCATED", created_at: "2026-09-06T00:01:00.000Z", updated_at: "2026-09-06T00:01:00.000Z",
};

export function json(data: unknown, status = 200, headers: Record<string, string> = {}): Response {
  return Response.json(data, { status, headers });
}

/** Keep the independent session-list read outside unrelated mutation spies. */
export function withSessionList(fetcher: (request: Request) => Response | Promise<Response>) {
  return (request: Request): Promise<Response> =>
    request.method === "GET" && new URL(request.url).pathname === "/api/admin/v1/sessions"
      ? Promise.resolve(json({ data: [] }))
      : Promise.resolve(fetcher(request));
}

export function withIdleMaintenance(fetcher: (request: Request) => Response | Promise<Response>) {
  return (request: Request): Promise<Response> =>
    request.method === "GET" && new URL(request.url).pathname === "/api/admin/v1/maintenance/jobs"
      ? Promise.resolve(json({ data: { active: null, latest: null } }))
      : Promise.resolve(fetcher(request));
}

export function apiError(code: string, message: string, status = 409): Response {
  return json({ error: { code, message, request_id: "test-request-id" } }, status);
}

export function apiOk<T>(data: T) {
  return { data: { data }, error: undefined, response: Response.json({}) };
}

export function siteFields(
  id: string,
  name: string,
  revision: number,
  access: Pick<Site["configuration"],
    "accepting_orders" | "notifications_enabled" | "notification_origin" | "return_origin"
  >,
) {
  return {
    client_id: id,
    api_client_id: id,
    revision,
    configuration: {
      name,
      ...access,
      collection: {
        mode: "FIXED",
        accounts: [{ account_id: "acc_1", weight: 1 }],
      },
      policy: {
        orders: {
          order_ttl_seconds: 300,
          amount_offset_maximum_cents: 99,
          amount_reuse_cooldown_seconds: 600,
          pending_order_limit: null,
        },
        display: {
          checkout_name: name,
          checkout_help_url: null,
          checkout_show_product_name: true,
        },
        notification_delivery: {
          timeout_milliseconds: 5000,
          maximum_attempts: 12,
          retry_base_seconds: 5,
          retry_maximum_seconds: 3600,
        },
      },
    },
    created_at: "2026-09-01T00:00:00.000Z",
    updated_at: "2026-09-01T00:00:00.000Z",
  } satisfies Partial<Site>;
}
