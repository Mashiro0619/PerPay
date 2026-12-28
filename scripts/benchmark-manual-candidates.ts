import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { loadReadProjections } from "./benchmark-fixture.ts";
import { withHttpFixture, login } from "../test/reconciliation-http-fixture.ts";
const count = Number(process.argv[2] ?? 10000);
assert.ok(Number.isSafeInteger(count) && count >= 100 && count <= 20000);
await withHttpFixture(async (f) => {
  const order = f.createOrder("manual-benchmark", 9999);
  const entry = f.recordCredit("manual-benchmark", order.payableAmountCents, 1);
  loadReadProjections(f, clone => {
    const orders = clone("payment_orders");
    const slots = clone("amount_slots");
    const events = clone("provider_raw_events");
    const entries = clone("ledger_entries");
    const closedAt = f.baseTime + 120000;

    for (let i = 1; i < count; i++) {
      const orderId = randomUUID();
      const ledgerEntryId = randomUUID();
      const rawEventId = randomUUID();
      const digest = createHash("sha256").update(orderId).digest("hex");
      const suffix = String(i).padStart(5, "0");

      orders.insert({
        order_id: orderId,
        merchant_order_no: "manual-" + suffix,
        idempotency_key_digest: digest,
        product_name: "人工选择基准中文 " + i,
        checkout_status: "CLOSED",
        closed_at: closedAt,
      });
      slots.insert({
        slot_id: randomUUID(),
        order_id: orderId,
        generation: i + 1,
        released_at: closedAt,
        release_reason: "CLOSED",
      });
      events.insert({
        raw_event_id: rawEventId,
        ordinal: i + 1,
        external_event_id: "manual-ledger-" + i,
        payload_fingerprint: digest,
      });
      entries.insert({
        ledger_entry_id: ledgerEntryId,
        raw_event_id: rawEventId,
        external_event_id: "manual-ledger-" + suffix,
        occurred_at: f.baseTime + i * 1000,
        semantic_fingerprint: digest,
        other_account: "基准交易方 " + i,
      });
    }
  });
  const auth = await login(f.app);
  const base = "/api/admin/v1/reconciliation/settlements/manual/";
  const samples = [];
  for (const query of [
    "orders?view=all&q=人工选择",
    "orders?ledger_entry_id=" + entry.ledgerEntryId,
    "orders?ledger_entry_id=" + entry.ledgerEntryId + "&view=all&q=100.00",
    "ledger-entries?order_id=" + order.orderId,
    "ledger-entries?order_id=" + order.orderId + "&view=all&q=manual-ledger",
    "ledger-entries?order_id=" + order.orderId + "&view=all&q=基准交易方",
  ]) {
    let cursor: string | null = null;
    const times: number[] = [];
    for (let i = 0; i < 2; i++) {
      const started = performance.now();
      const response = await f.app.request(
        base + query + "&limit=10" + (cursor ? "&cursor=" + cursor : ""),
        { headers: { cookie: auth.cookie } },
      );
      assert.equal(response.status, 200, await response.clone().text());
      const body = (await response.json()) as {
        data: unknown[];
        page: { next_cursor: string | null };
      };
      times.push(Number((performance.now() - started).toFixed(3)));
      assert.equal(body.data.length, 10);
      cursor = body.page.next_cursor;
      assert.ok(cursor);
    }
    samples.push({ query, firstMs: times[0], nextMs: times[1] });
  }
  console.log(
    JSON.stringify(
      {
        fixture:
          "disposable synthetic read projections, triggers restored before queries; not financial-write evidence",
        orders: count,
        ledgerEntries: count,
        samples,
      },
      null,
      2,
    ),
  );
});
