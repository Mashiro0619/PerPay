import { exportOrders } from "../src/http/order-export.ts";
import { beijingDate } from "../src/shared/created-dates.ts";
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { loadReadProjections } from "./benchmark-fixture.ts";
import { withHttpFixture, login } from "../test/reconciliation-http-fixture.ts";
import { configureTestSiteNotifications } from "../test/site-notification-fixture.ts";

// All records live in the fixture's temporary database. No provider/notification workers run.
const count = Number(process.argv[2] ?? 10000);
if (!Number.isInteger(count) || count < 100 || count > 20000)
  throw new Error("count must be between 100 and 20000");
await withHttpFixture(async (f) => {
  const site = configureTestSiteNotifications(f.services.sites, "default",
    {
      enabled: true,
      allowed_origin: "https://bench.example.test",
      timeout_milliseconds: 5000,
      maximum_attempts: 3,
      retry_base_seconds: 10,
      retry_maximum_seconds: 60,
    },
    {
      actorId: "admin",
      requestId: "query-benchmark",
      remoteAddressHash: "0".repeat(64),
    },
  );
  const seed = performance.now();
  f.createSettlement(
    "bench-template",
    2000,
    "https://bench.example.test/notify/template",
  );

  const reminderBenchmark = process.argv[3] === "work-items";
  if (reminderBenchmark) {
    const claim = f.webhooks.claimNext({
      clientId: site.clientId,
      siteRevision: site.revision,
      now: Date.now(),
      leaseMilliseconds: 30000,
      maximumAttempts: 3,
    })!;
    f.webhooks.completeAttempt({
      deliveryId: claim.delivery.deliveryId,
      attemptId: claim.attempt.attemptId,
      leaseToken: claim.attempt.leaseToken,
      outcome: "RETRYABLE_FAILURE",
      now: Date.now(),
      maximumAttempts: 3,
      retryBaseMilliseconds: 600000,
      retryMaximumMilliseconds: 600000,
      errorCode: "benchmark_timeout",
    });
  }
  loadReadProjections(f, clone => {
    const events = clone("provider_raw_events");
    const entries = clone("ledger_entries");
    const orders = clone("payment_orders");
    const sessions = clone("checkout_sessions");
    const targets = clone("webhook_targets");
    const operations = clone("financial_operations");
    const matches = clone("payment_matches");
    const outbox = clone("outbox_events");
    const deliveries = clone("webhook_deliveries");

    for (let i = 1; i < count; i++) {
      const rawEventId = randomUUID();
      const ledgerEntryId = randomUUID();
      const orderId = randomUUID();
      const eventId = randomUUID();
      const targetId = randomUUID();
      const operationId = randomUUID();
      const digest = createHash("sha256").update(orderId).digest("hex");
      const suffix = String(i).padStart(5, "0");
      const externalId = "bench-ext-" + suffix;

      events.insert({ raw_event_id: rawEventId, ordinal: i, external_event_id: externalId });
      entries.insert({ ledger_entry_id: ledgerEntryId, raw_event_id: rawEventId, external_event_id: externalId });
      orders.insert({
        order_id: orderId,
        merchant_order_no: "bench-" + suffix,
        idempotency_key_digest: digest,
        product_name: "基准中文项目 " + i,
        requested_amount_cents: 2000 + i,
        payable_amount_cents: 2001 + i,
        received_amount_cents: 2001 + i,
      });
      sessions.insert({ checkout_id: randomUUID(), order_id: orderId, token_digest: digest });
      targets.insert({ target_id: targetId, order_id: orderId });
      operations.insert({
        financial_operation_id: operationId,
        order_id: orderId,
        ledger_entry_id: ledgerEntryId,
        operation_key: operationId,
      });
      matches.insert({
        payment_match_id: randomUUID(),
        ledger_entry_id: ledgerEntryId,
        order_id: orderId,
        candidate_id: null,
        created_by_operation_id: operationId,
        resolved_by_operation_id: matches.template.resolved_by_operation_id ? operationId : null,
      });
      outbox.insert({ outbox_event_id: eventId, aggregate_id: orderId, financial_operation_id: operationId });
      deliveries.insert({
        delivery_id: randomUUID(),
        outbox_event_id: eventId,
        target_id: targetId,
        request_key: randomUUID(),
      });
    }
  });
  const seedMs = Number((performance.now() - seed).toFixed(1));
  const auth = await login(f.app);
  const rows: Array<{
    resource: string;
    query: string;
    firstMs: number;
    nextMs: number | null;
    returned: number;
  }> = [];
  const date = beijingDate(f.baseTime);
  const dateQuery = "created_from=" + date + "&created_to=" + date;
  for (const [resource, query] of [
    ["orders", dateQuery],
    ["webhooks/deliveries", dateQuery + "&sort_order=desc"],
    ["orders", "q=bench-000&sort_by=created_at&sort_order=desc"],
    ["orders", "q=bench-&sort_by=payable_amount_cents&sort_order=asc"],
    ["orders", "sort_by=received_amount_cents&sort_order=desc"],
    ["webhooks/deliveries", "q=notify/&sort_by=created_at&sort_order=asc"],
    ["webhooks/deliveries", "q=bench-&sort_by=attempt_count&sort_order=desc"],
    ["webhooks/deliveries", "sort_by=next_attempt_at&sort_order=desc"],
    ...(reminderBenchmark
      ? ([
          ["work-items", "q=基准中文&sort_by=created_at&sort_order=asc"],
          [
            "work-items",
            "q=benchmark_timeout&sort_by=actionable_at&sort_order=desc",
          ],
        ] as const)
      : []),
  ] as const) {
    const path = "/api/admin/v1/" + resource + "?limit=20&" + query;
    const start = performance.now();
    const response = await f.app.request(path, {
      headers: { cookie: auth.cookie },
    });
    assert.equal(response.status, 200);
    const firstMs = performance.now() - start;
    const body = (await response.json()) as {
      data: Record<string, string>[];
      page: { next_cursor: string | null };
    };
    let nextMs: number | null = null;
    if (body.page.next_cursor) {
      const start = performance.now();
      const next = await f.app.request(
        path + "&cursor=" + body.page.next_cursor,
        { headers: { cookie: auth.cookie } },
      );
      assert.equal(next.status, 200);
      nextMs = performance.now() - start;
      const second = await next.json() as typeof body;
      const key = resource === "work-items" ? "resource_id" : resource === "orders" ? "order_id" : "delivery_id";
      const ids = [...body.data, ...second.data].map(row => row[key]);
      assert.ok(ids.every(Boolean) && second.data.length > 0, resource + " missing page or identifier");
      assert.equal(new Set(ids).size, ids.length, resource + " repeated a row across pages");
      if (query.startsWith("q=") && resource !== "orders") {
        // The cloned deliveries have identical timestamps and attempt counts.
        // Check the complete tiebreak order independently of the cursor code.
        const direction = query.endsWith("=asc") ? "ASC" : "DESC";
        const keyword = new URLSearchParams(query).get("q")!;
        const expected = f.database.read(db => db.prepare(`
          SELECT delivery_id FROM webhook_deliveries AS d
            JOIN outbox_events AS e ON e.outbox_event_id = d.outbox_event_id
            JOIN payment_orders AS o ON o.order_id = e.aggregate_id
            JOIN webhook_targets AS t ON t.target_id = d.target_id
           WHERE instr(o.merchant_order_no, ?) OR instr(o.product_name, ?)
              OR instr(t.target_url, ?) OR instr(d.last_error_code, ?)
           ORDER BY delivery_id ${direction} LIMIT 40`).all(keyword, keyword, keyword, keyword).map(row => row.delivery_id));
        assert.deepEqual(ids, expected, resource + " skipped or reordered a delivery");
      }
    }
    rows.push({
      resource,
      query,
      firstMs: Number(firstMs.toFixed(3)),
      nextMs: nextMs === null ? null : Number(nextMs.toFixed(3)),
      returned: body.data.length,
    });
  }
  if (count <= 10000) {
    const start = performance.now();
    const csv = await exportOrders(f.database, {created_from:date,created_to:date}, f.baseTime);
    const returned = csv.split("\r\n").length - 2;
    assert.equal(returned, count);
    rows.push({resource:"orders/export",query:dateQuery,firstMs:Number((performance.now()-start).toFixed(3)),nextMs:null,returned});
  }
  const indexes = f.database.read((db) =>
    db
      .prepare(
        "SELECT name FROM sqlite_master WHERE type='index' AND name LIKE '%_list_idx' ORDER BY name",
      )
      .all(),
  );
  console.log(
    JSON.stringify(
      {
        count,
        fixture:
          "bulk synthetic read projections; all write triggers restored before measurement",
        seedMs,
        rows,
        indexes,
      },
      null,
      2,
    ),
  );
});
