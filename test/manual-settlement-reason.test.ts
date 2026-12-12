import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { describe, it } from "node:test";

import {
  financialDecisionRequestSchema,
  linkedFinancialDecisionRequestSchema,
  manualSettlementRequestSchema,
} from "../src/reconciliation/index.ts";
import { withHttpFixture, login, postFinancial, responseData, responseErrorCode, readCount } from "./reconciliation-http-fixture.ts";

const manualPath = "/api/admin/v1/reconciliation/settlements/manual";

describe("optional manual settlement reasons", () => {
  it("normalizes omitted, null and blank reasons without relaxing other financial decisions", () => {
    const linked = { financial_operation_id: randomUUID(), order_id: randomUUID(), ledger_entry_id: randomUUID() };
    const input = { ...linked, order_version: 1, ledger_match_count: 0 };
    for (const reason of [undefined, null, "", "   "]) {
      const body = reason === undefined ? input : { ...input, reason };
      assert.equal(manualSettlementRequestSchema.parse(body).reason, null);
      assert.equal(linkedFinancialDecisionRequestSchema.safeParse(reason === undefined ? linked : { ...linked, reason }).success, false);
      assert.equal(financialDecisionRequestSchema.safeParse({ financial_operation_id: input.financial_operation_id, reason }).success, false);
    }
    assert.equal(manualSettlementRequestSchema.parse({ ...input, reason: "核对后关联" }).reason, "核对后关联");
    for (const reason of [" leading", "trailing ", "line\nbreak", "nul\0byte", "x".repeat(513), " ".repeat(513), 123, {}, []]) {
      assert.equal(manualSettlementRequestSchema.safeParse({ ...input, reason }).success, false);
    }
    assert.equal(manualSettlementRequestSchema.safeParse({ ...input, operation_type: "AUTO_SETTLEMENT" }).success, false);
  });

  for (const variant of ["omitted", "null", "empty", "blank"] as const) {
    it("accepts a " + variant + " reason for a mismatched amount and replays one immutable operation", async () => {
      await withHttpFixture(async (fixture) => {
        const auth = await login(fixture.app);
        const order = fixture.createOrder("optional-" + variant, 9);
        const entry = fixture.recordCredit("optional-" + variant, 19_901, 1);
        const input = { financial_operation_id: randomUUID(), order_id: order.orderId, ledger_entry_id: entry.ledgerEntryId,
          order_version: order.version, ledger_match_count: 0 };
        const reason = variant === "null" ? null : variant === "empty" ? "" : "   ";
        const body = variant === "omitted" ? input : { ...input, reason };
        const response = await postFinancial(fixture.app, manualPath, auth, body);
        assert.equal(response.status, 200);
        const saved = await responseData<Record<string, any>>(response);
        assert.equal(saved.operation.reason, null);
        assert.equal(saved.operation.actor_id, "admin");
        assert.equal(saved.payment_match.evidence.reason, null);
        assert.equal(saved.payment_match.evidence.schema, "perpay:manual-settlement:v2");
        const orderResponse = await fixture.app.request("/api/admin/v1/orders/" + order.orderId, { headers: { cookie: auth.cookie } });
        const updatedOrder = await responseData<Record<string, any>>(orderResponse);
        assert.equal(updatedOrder.payment.received_amount_cents, 19_901);
        assert.equal(updatedOrder.payment.basis, "MANUAL");
        for (const equivalent of [input, { ...input, reason: null }, { ...input, reason: "" }, { ...input, reason: "   " }]) {
          const replay = await postFinancial(fixture.app, manualPath, auth, equivalent);
          assert.equal(replay.status, 200);
          const replayed = await responseData<Record<string, any>>(replay);
          assert.equal(replayed.operation.financial_operation_id, input.financial_operation_id);
          assert.equal(replayed.replayed, true);
        }
        const changed = await postFinancial(fixture.app, manualPath, auth, { ...input, reason: "补充理由不得篡改原操作" });
        assert.equal(changed.status, 409);
        assert.equal(await responseErrorCode(changed), "operation_conflict");
        fixture.database.read((connection) => {
          const row = connection.prepare("SELECT reason, request_json FROM financial_operations WHERE financial_operation_id = ?").get(input.financial_operation_id)!;
          assert.equal(row.reason, null);
          assert.equal(JSON.parse(String(row.request_json)).reason, null);
          assert.equal(readCount(connection, "financial_operations"), 1);
          assert.equal(readCount(connection, "ledger_transactions"), 1);
          assert.equal(readCount(connection, "outbox_events"), 1);
        });
        assert.equal(fixture.database.integrityCheck().ok, true);
      });
    });
  }

  it("keeps authentication, ledger eligibility and reversal reasons mandatory", async () => {
    await withHttpFixture(async (fixture) => {
      const auth = await login(fixture.app);
      const order = fixture.createOrder("reason-boundary", 999);
      const debit = fixture.recordDebit("reason-boundary-debit", 900, 1);
      const input = { financial_operation_id: randomUUID(), order_id: order.orderId, ledger_entry_id: debit.ledgerEntryId,
        order_version: order.version, ledger_match_count: 0 };
      const anonymous = await fixture.app.request(manualPath, { method: "POST", body: JSON.stringify(input), headers: { "content-type": "application/json" } });
      assert.equal(anonymous.status, 401);
      const noCsrf = await fixture.app.request(manualPath, { method: "POST", body: JSON.stringify(input), headers: { cookie: auth.cookie, origin: "http://localhost:6190", "content-type": "application/json" } });
      assert.equal(noCsrf.status, 403);
      assert.equal((await postFinancial(fixture.app, manualPath, auth, input)).status, 409);
      const credit = fixture.recordCredit("reason-boundary-credit", order.payableAmountCents, 2);
      const settled = fixture.reconciliation.settleManually({ financialOperationId: input.financial_operation_id, orderId: order.orderId, ledgerEntryId: credit.ledgerEntryId, actorId: "admin" });
      assert.equal(settled.operation.reason, null);
      const reverse = await postFinancial(fixture.app, "/api/admin/v1/reconciliation/matches/" + settled.paymentMatch.paymentMatchId + "/actions/reverse", auth, { financial_operation_id: randomUUID() });
      assert.equal(reverse.status, 422);
      const secondOrder = fixture.createOrder("already-allocated", 899);
      const allocated = await postFinancial(fixture.app, manualPath, auth, { ...input, financial_operation_id: randomUUID(),
        order_id: secondOrder.orderId, order_version: secondOrder.version, ledger_entry_id: credit.ledgerEntryId, ledger_match_count: 1 });
      assert.equal(allocated.status, 409);
      assert.equal(fixture.database.integrityCheck().ok, true);
    });
  });
});
