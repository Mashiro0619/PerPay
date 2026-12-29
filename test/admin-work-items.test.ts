import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { BASELINE_V53_SQL } from "../src/database/baseline-v53.ts";
import { AdminOperationError } from "../src/database/admin-operation-store.ts";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { AppDatabase } from "../src/database/database.ts";
import { createApp } from "../src/http/app.ts";
import { ListQueryError } from "../src/shared/list-query.ts";
import {
  adminWorkItemPage, adminWorkItemSummary, ignoreAllAdminWorkItems, ignoreSelectedAdminWorkItems, restoreAdminWorkItem,
  type AdminWorkItem,
  type AdminWorkItemCursor,
  type AdminWorkItemPage,
  type AdminWorkItemType,
} from "../src/http/admin-work-items.ts";
import { decodeListCursor, encodeListCursor } from "../src/http/list-cursor.ts";
import { SANDBOX_PROVIDER_ENDPOINT } from "../src/settings/model.ts";
import {
  createConfiguredHttpServices,
  loginResponse,
  responseErrorCode as errorCode,
} from "./http-fixture.ts";

const IDS = {
  retryNewest: "00000000-0000-4000-8000-000000000001",
  retrySameTime: "00000000-0000-4000-8000-000000000002",
  conflict: "00000000-0000-4000-8000-000000000003",
  exceptionLower: "00000000-0000-4000-8000-000000000004",
  exceptionHigher: "00000000-0000-4000-8000-000000000005",
  deadLetter: "00000000-0000-4000-8000-000000000006",
  supersededDeadLetter: "00000000-0000-4000-8000-000000000007",
  successor: "00000000-0000-4000-8000-000000000008",
  excludedPending: "00000000-0000-4000-8000-000000000009",
  excludedLeased: "00000000-0000-4000-8000-00000000000a",
  excludedAcknowledged: "00000000-0000-4000-8000-00000000000b",
  orderLinked: "00000000-0000-4000-8000-00000000000c",
  orderFallback: "00000000-0000-4000-8000-00000000000d",
} as const;

describe("administrator work item projection", () => {
  it("counts the full website ACTIVE view without mixing unallocated items or truncating to a page", () => {
    withFixture(({ database, connection, readCount }) => {
      connection.exec("ALTER TABLE payment_orders ADD COLUMN api_client_id TEXT NOT NULL DEFAULT 'site_a'");
      connection.prepare("UPDATE payment_orders SET api_client_id = 'site_b' WHERE order_id = ?").run(IDS.orderFallback);
      connection.exec("INSERT INTO payment_orders(order_id, collection_profile_id, api_client_id) VALUES ('order-exception-lower', 'profile-linked', 'site_a')");
      assert.deepEqual(adminWorkItemSummary(database, "site_a"), { total: 3, financial_exceptions: 1, ledger_conflicts: 0, notification_failures: 2 });
      assert.equal(readCount(), 1);
      assert.deepEqual(adminWorkItemSummary(database, "site_b"), { total: 1, financial_exceptions: 0, ledger_conflicts: 0, notification_failures: 1 });
      assert.equal(adminWorkItemSummary(database).total, 6);
      for (let index = 0; index < 205; index++) {
        connection.prepare("INSERT INTO financial_exceptions VALUES (?, 'older-generation', 'UNMATCHED_CREDIT', NULL, 'order-exception-lower', NULL, 'OPEN', 1500)").run(randomUUID());
      }
      assert.equal(adminWorkItemSummary(database, "site_a").total, 208);
      assert.equal(adminWorkItemPage(database, { type: "ALL", apiClientId: "site_a", cursor: null, limit: 4 }).items.length, 4);
      ignoreAllAdminWorkItems(database, { operation_id: randomUUID(), type: "ALL", api_client_id: "site_a" }, { actorId: "admin", now: 2000 });
      assert.equal(adminWorkItemSummary(database, "site_a").total, 0);
      assert.equal(adminWorkItemSummary(database, "site_b").total, 1);
      assert.equal(adminWorkItemSummary(database).total, 3);
      restoreAdminWorkItem(database, { operation_id: randomUUID(), type: "NOTIFICATION_FAILURE", resource_id: IDS.retryNewest }, { actorId: "admin", now: 3000 });
      assert.equal(adminWorkItemSummary(database, "site_a").notification_failures, 1);
      connection.prepare("UPDATE webhook_deliveries SET status = 'ACKNOWLEDGED' WHERE delivery_id = ?").run(IDS.retryNewest);
      assert.equal(adminWorkItemSummary(database, "site_a").total, 0);
      assert.throws(() => adminWorkItemSummary(database, "bad/site"));
    });
  });
  it("scopes reminders and bulk ignore by explicit order ownership, leaving unallocated conflicts global", () => {
    withFixture(({ database, connection }) => {
      connection.exec("ALTER TABLE payment_orders ADD COLUMN api_client_id TEXT NOT NULL DEFAULT 'site_a'");
      connection.prepare("UPDATE payment_orders SET api_client_id = 'site_b' WHERE order_id = ?").run(IDS.orderFallback);
      connection.prepare("INSERT INTO payment_orders(order_id, collection_profile_id, api_client_id) VALUES ('order-exception-lower', 'profile-linked', 'site_a')").run();
      const page = (apiClientId?: string, visibility: "ACTIVE" | "IGNORED" = "ACTIVE") => adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 20, visibility, ...(apiClientId ? { apiClientId } : {}) });
      const a = page("site_a"), b = page("site_b");
      assert.equal(a.items.length, 3); assert.equal(b.items.length, 1);
      assert.ok(a.items.every(item => item.type !== "LEDGER_CONFLICT"));
      assert.ok(!a.items.some(item => item.resource_id === IDS.exceptionHigher));
      const command = { operation_id: randomUUID(), type: "ALL" as const, api_client_id: "site_a" };
      assert.equal(ignoreAllAdminWorkItems(database, command, { actorId: "admin", now: 4000 }).ignored_count, 3);
      assert.equal(page("site_a").items.length, 0);
      assert.equal(page("site_a", "IGNORED").items.length, 3);
      assert.equal(page("site_b").items.length, 1);
      assert.equal(page().items.length, 3);
      assert.equal(ignoreAllAdminWorkItems(database, command, { actorId: "admin", now: 5000 }).ignored_count, 3);
      assert.throws(() => ignoreAllAdminWorkItems(database, { ...command, api_client_id: "site_b" }, { actorId: "admin", now: 5000 }), AdminOperationError);
    });
  });
  for (const scenario of [
    { name: "cross-site new calls", scope: "site_b", expectedScope: "site_a", replay: false },
    { name: "new calls without a scope", scope: undefined, expectedScope: "site_a", replay: false },
    { name: "cross-site replays", scope: "site_a", expectedScope: "site_b", replay: true },
    { name: "unscoped replays", scope: undefined, expectedScope: "site_a", replay: true },
  ] as const) {
    it(`rejects ${scenario.name} at the bulk ignore site boundary without changing records`, () => {
      withSiteWorkItemsFixture(({ database, connection }) => {
        const seed = {
          operation_id: randomUUID(), type: "ALL" as const,
          ...(scenario.replay && scenario.scope === undefined ? {} : { api_client_id: "site_a" }),
        };
        ignoreAllAdminWorkItems(database, seed, { actorId: "admin", expectedClientId: seed.api_client_id, now: 1000 });
        const command = scenario.replay ? seed : {
          operation_id: randomUUID(), type: "ALL" as const,
          ...(scenario.scope === undefined ? {} : { api_client_id: scenario.scope }),
        };
        const before = adminOperationSnapshot(connection);
        assert.throws(
          () => ignoreAllAdminWorkItems(database, command, { actorId: "admin", expectedClientId: scenario.expectedScope, now: 2000 }),
          (error: unknown) => error instanceof AdminOperationError && error.status === 409 && error.code === "site_scope_conflict",
        );
        assert.deepEqual(adminOperationSnapshot(connection), before);
      });
    });
  }

  it("preserves same-site and global bulk ignore success and replay semantics", () => {
    withSiteWorkItemsFixture(({ database, connection }) => {
      const command = { operation_id: randomUUID(), type: "ALL" as const, api_client_id: "site_a" };
      const result = ignoreAllAdminWorkItems(database, command, { actorId: "admin", expectedClientId: "site_a", now: 1000 });
      assert.equal(result.ignored_count, 3);
      assert.equal(adminWorkItemSummary(database, "site_a").total, 0);
      assert.equal(adminWorkItemSummary(database, "site_b").total, 1);
      connection.prepare("INSERT INTO financial_exceptions VALUES (?, 'primary', 'UNMATCHED_CREDIT', NULL, 'order-exception-lower', NULL, 'OPEN', 1500)").run(randomUUID());
      const beforeReplay = adminOperationSnapshot(connection);
      assert.deepEqual(ignoreAllAdminWorkItems(database, command, { actorId: "admin", expectedClientId: "site_a", now: 2000 }), result);
      assert.deepEqual(ignoreAllAdminWorkItems(database, command, { actorId: "admin", now: 2000 }), result);
      assert.deepEqual(adminOperationSnapshot(connection), beforeReplay);
      assert.equal(adminWorkItemSummary(database, "site_a").total, 1);
      assert.equal(adminWorkItemSummary(database, "site_b").total, 1);
      const globalCommand = { operation_id: randomUUID(), type: "ALL" as const };
      const globalResult = ignoreAllAdminWorkItems(database, globalCommand, { actorId: "admin", now: 3000 });
      assert.equal(globalResult.ignored_count, 4);
      assert.equal(adminWorkItemSummary(database).total, 0);
      const beforeGlobalReplay = adminOperationSnapshot(connection);
      assert.deepEqual(ignoreAllAdminWorkItems(database, globalCommand, { actorId: "admin", now: 4000 }), globalResult);
      assert.deepEqual(adminOperationSnapshot(connection), beforeGlobalReplay);
    });
  });

  it("runs against the current empty application schema", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-admin-work-items-"));
    const database = await AppDatabase.open(join(directory, "perpay.sqlite3"));
    try {
      assert.deepEqual(adminWorkItemSummary(database), { total: 0, financial_exceptions: 0, ledger_conflicts: 0, notification_failures: 0 });
      assert.deepEqual(
        adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 20 }),
        { items: [], nextCursor: null },
      );
    } finally {
      database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("combines only actionable states across provider generations in one read", () => {
    withFixture(({ database, readCount }) => {
      const page = adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 20 });

      assert.equal(readCount(), 1);
      assert.equal(page.nextCursor, null);
      assert.deepEqual(page.items.map(itemIdentity), [
        `NOTIFICATION_FAILURE:${IDS.retryNewest}`,
        `NOTIFICATION_FAILURE:${IDS.retrySameTime}`,
        `LEDGER_CONFLICT:${IDS.conflict}`,
        `FINANCIAL_EXCEPTION:${IDS.exceptionHigher}`,
        `FINANCIAL_EXCEPTION:${IDS.exceptionLower}`,
        `NOTIFICATION_FAILURE:${IDS.deadLetter}`,
      ]);

      const linked = requireItem(page.items, IDS.retryNewest, "NOTIFICATION_FAILURE");
      assert.equal(linked.provider_account_key, "generation-2");
      assert.equal(linked.event_type, "PAYMENT_CONFIRMED");
      assert.equal(linked.status, "RETRY_WAIT");
      assert.equal(linked.attempt_count, 1);
      assert.equal(linked.last_error_code, "transport_timeout");
      assert.equal(linked.created_at, new Date(100).toISOString());
      assert.equal(linked.actionable_at, new Date(401).toISOString());

      const fallback = requireItem(page.items, IDS.deadLetter, "NOTIFICATION_FAILURE");
      assert.equal(fallback.provider_account_key, "legacy-generation");
      assert.equal(fallback.status, "DEAD_LETTER");
      assert.equal(fallback.next_attempt_at, null);
      assert.equal(fallback.dead_lettered_at, new Date(251).toISOString());

      assert.equal(page.items.some((item) => item.resource_id === IDS.supersededDeadLetter), false);
      assert.equal(page.items.some((item) => item.resource_id === IDS.successor), false);
      assert.equal(page.items.some((item) => item.resource_id === IDS.excludedPending), false);
      assert.equal(page.items.some((item) => item.resource_id === IDS.excludedLeased), false);
      assert.equal(page.items.some((item) => item.resource_id === IDS.excludedAcknowledged), false);
    });
  });

  it("validates stored retry times even when the response hides them for dead letters", () => {
    withFixture(({ database, connection }) => {
      connection.prepare("UPDATE webhook_deliveries SET next_attempt_at = -1 WHERE delivery_id = ?")
        .run(IDS.deadLetter);
      assert.throws(
        () => adminWorkItemPage(database, { type: "NOTIFICATION_FAILURE", cursor: null, limit: 20 }),
        /administrator work item value is invalid/,
      );
    });
  });

  it("counts exactly the global active projection in one read without a page limit", () => {
    withFixture(({ database, connection, readCount }) => {
      assert.deepEqual(adminWorkItemSummary(database), {
        total: 6, financial_exceptions: 2, ledger_conflicts: 1, notification_failures: 3,
      });
      assert.equal(readCount(), 1);
      for (let index = 0; index < 205; index += 1) {
        connection.prepare("INSERT INTO financial_exceptions VALUES (?, 'older-generation', 'UNMATCHED_CREDIT', NULL, NULL, NULL, 'OPEN', 1500)").run(randomUUID());
      }
      assert.deepEqual(adminWorkItemSummary(database), {
        total: 211, financial_exceptions: 207, ledger_conflicts: 1, notification_failures: 3,
      });
    });
  });

  it("keeps counts synchronized with ignore, restore, retry, redelivery and resolved history", () => {
    withFixture(({ database, connection }) => {
      const check = () => {
        const items = adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 200 }).items;
        const summary = adminWorkItemSummary(database);
        assert.deepEqual(summary, {
          total: items.length,
          financial_exceptions: items.filter(item => item.type === "FINANCIAL_EXCEPTION").length,
          ledger_conflicts: items.filter(item => item.type === "LEDGER_CONFLICT").length,
          notification_failures: items.filter(item => item.type === "NOTIFICATION_FAILURE").length,
        });
        return summary;
      };
      for (const category of ["UNMATCHED_DEBIT", "UNLINKED_REFUND"]) {
        connection.prepare("INSERT INTO financial_exceptions VALUES (?, 'primary', ?, NULL, NULL, NULL, 'OPEN', 700)").run(randomUUID(), category);
      }
      assert.equal(check().total, 6);
      const ignore = { operation_id: randomUUID(), type: "ALL" as const };
      ignoreAllAdminWorkItems(database, ignore, { actorId: "admin", now: 1000 });
      assert.equal(check().total, 0);
      assert.equal(adminWorkItemPage(database, { type: "ALL", visibility: "IGNORED", cursor: null, limit: 200 }).items.length, 6);
      connection.prepare("UPDATE webhook_deliveries SET status = 'DEAD_LETTER', updated_at = 1500 WHERE delivery_id = ?").run(IDS.retryNewest);
      assert.equal(check().total, 0);
      const restore = { operation_id: randomUUID(), type: "NOTIFICATION_FAILURE" as const, resource_id: IDS.retryNewest };
      restoreAdminWorkItem(database, restore, { actorId: "admin", now: 2000 });
      assert.equal(check().notification_failures, 1);
      // An exact batch retry must not re-ignore a restored reminder.
      ignoreAllAdminWorkItems(database, ignore, { actorId: "admin", now: 3000 });
      assert.equal(check().notification_failures, 1);
      connection.prepare("UPDATE webhook_deliveries SET status = 'ACKNOWLEDGED' WHERE delivery_id = ?").run(IDS.retryNewest);
      assert.equal(check().total, 0);
      connection.prepare("UPDATE webhook_deliveries SET status = 'RETRY_WAIT' WHERE delivery_id = ?").run(IDS.successor);
      assert.equal(check().notification_failures, 1);
      restoreAdminWorkItem(database, { operation_id: randomUUID(), type: "FINANCIAL_EXCEPTION", resource_id: IDS.exceptionLower }, { actorId: "admin", now: 4000 });
      assert.equal(check().financial_exceptions, 1);
      connection.prepare("UPDATE financial_exceptions SET status = 'RESOLVED' WHERE exception_id = ?").run(IDS.exceptionLower);
      assert.equal(check().financial_exceptions, 0);
      assert.equal(check().notification_failures, 1);
    });
  });

  it("uses a deterministic descending keyset cursor without duplicates", () => {
    withFixture(({ database }) => {
      const seen: string[] = [];
      let cursor: AdminWorkItemCursor | null = null;
      do {
        const page: AdminWorkItemPage = adminWorkItemPage(database, { type: "ALL", cursor, limit: 1 });
        assert.equal(page.items.length, 1);
        seen.push(itemIdentity(page.items[0]!));
        cursor = page.nextCursor;
      } while (cursor !== null);

      assert.deepEqual(seen, [
        `NOTIFICATION_FAILURE:${IDS.retryNewest}`,
        `NOTIFICATION_FAILURE:${IDS.retrySameTime}`,
        `LEDGER_CONFLICT:${IDS.conflict}`,
        `FINANCIAL_EXCEPTION:${IDS.exceptionHigher}`,
        `FINANCIAL_EXCEPTION:${IDS.exceptionLower}`,
        `NOTIFICATION_FAILURE:${IDS.deadLetter}`,
      ]);
      assert.equal(new Set(seen).size, seen.length);
    });
  });

  it("selects manual attention before newer automatic retries across the complete result set", () => {
    withFixture(({ database, readCount }) => {
      const page = adminWorkItemPage(database, {
        type: "ALL", cursor: null, limit: 4,
        query: { q: "", sortBy: "priority", sortOrder: "desc" },
      });
      assert.equal(readCount(), 1);
      assert.deepEqual(page.items.map(itemIdentity), [
        `LEDGER_CONFLICT:${IDS.conflict}`,
        `FINANCIAL_EXCEPTION:${IDS.exceptionHigher}`,
        `FINANCIAL_EXCEPTION:${IDS.exceptionLower}`,
        `NOTIFICATION_FAILURE:${IDS.deadLetter}`,
      ]);
      assert.deepEqual(page.nextCursor?.position, {
        value: 251, keys: ["1", "NOTIFICATION_FAILURE", IDS.deadLetter],
      });
      const second = adminWorkItemPage(database, {
        type: "ALL", cursor: page.nextCursor, limit: 4,
        query: { q: "", sortBy: "priority", sortOrder: "desc" },
      });
      assert.deepEqual(second.items.map(itemIdentity), [
        `NOTIFICATION_FAILURE:${IDS.retryNewest}`,
        `NOTIFICATION_FAILURE:${IDS.retrySameTime}`,
      ]);
      assert.equal(second.nextCursor, null);
    });
  });

  it("paginates priority groups and equal timestamps deterministically in both directions", () => {
    withFixture(({ database, connection }) => {
      connection.prepare("UPDATE webhook_deliveries SET updated_at = 401 WHERE delivery_id = ?").run(IDS.retrySameTime);
      const descending = [
        IDS.conflict, IDS.exceptionHigher, IDS.exceptionLower, IDS.deadLetter,
        IDS.retrySameTime, IDS.retryNewest,
      ];
      for (const sortOrder of ["desc", "asc"] as const) {
        for (const limit of [1, 3, 5]) {
          const seen: string[] = [];
          let cursor: AdminWorkItemCursor | null = null;
          do {
            const page: AdminWorkItemPage = adminWorkItemPage(database, {
              type: "ALL", cursor, limit, query: { q: "", sortBy: "priority", sortOrder },
            });
            seen.push(...page.items.map((item) => item.resource_id));
            cursor = page.nextCursor;
            assert.ok(seen.length <= descending.length, "Priority paging must make progress");
          } while (cursor);
          assert.deepEqual(seen, sortOrder === "desc" ? descending : descending.toReversed());
          assert.equal(new Set(seen).size, seen.length);
        }
      }
    });
  });

  it("applies priority after website and reminder-type filters while preserving the active view", () => {
    withFixture(({ database, connection }) => {
      connection.exec("ALTER TABLE payment_orders ADD COLUMN api_client_id TEXT NOT NULL DEFAULT 'site_a'");
      connection.prepare("UPDATE payment_orders SET api_client_id = 'site_b' WHERE order_id = ?").run(IDS.orderFallback);
      connection.exec("INSERT INTO payment_orders(order_id, collection_profile_id, api_client_id) VALUES ('order-exception-lower', 'profile-linked', 'site_a')");
      const query = { q: "", sortBy: "priority", sortOrder: "desc" } as const;
      const a = adminWorkItemPage(database, { type: "ALL", apiClientId: "site_a", query, cursor: null, limit: 1 });
      assert.equal(a.items[0]?.resource_id, IDS.exceptionLower);
      assert.equal(adminWorkItemPage(database, { type: "ALL", apiClientId: "site_b", query, cursor: null, limit: 1 }).items[0]?.resource_id, IDS.deadLetter);
      assert.equal(adminWorkItemPage(database, { type: "NOTIFICATION_FAILURE", apiClientId: "site_a", query, cursor: null, limit: 1 }).items[0]?.resource_id, IDS.retryNewest);
      ignoreAllAdminWorkItems(database, { operation_id: randomUUID(), type: "FINANCIAL_EXCEPTION", api_client_id: "site_a" }, { actorId: "admin", now: 3000 });
      assert.equal(adminWorkItemPage(database, { type: "ALL", apiClientId: "site_a", query, cursor: null, limit: 1 }).items[0]?.resource_id, IDS.retryNewest);
    });
  });

  it("rejects ignored priority views and malformed composite positions before reading", () => {
    withFixture(({ database, readCount }) => {
      const query = { q: "", sortBy: "priority", sortOrder: "desc" } as const;
      assert.throws(() => adminWorkItemPage(database, {
        type: "ALL", visibility: "IGNORED", query, cursor: null, limit: 1,
      }), ListQueryError);
      for (const position of [
        { value: 300, keys: ["2", "LEDGER_CONFLICT", IDS.conflict] },
        { value: null, keys: ["1", "LEDGER_CONFLICT", IDS.conflict] },
        { value: -1, keys: ["1", "LEDGER_CONFLICT", IDS.conflict] },
        { value: 300, keys: ["LEDGER_CONFLICT", IDS.conflict] },
        { value: 300, keys: ["1", "UNKNOWN", IDS.conflict] },
        { value: 300, keys: ["1", "LEDGER_CONFLICT", "not-an-id"] },
      ]) {
        assert.throws(() => adminWorkItemPage(database, {
          type: "ALL", query, limit: 1,
          cursor: { actionableAt: 300, kind: "LEDGER_CONFLICT", itemId: IDS.conflict, position },
        }), ListQueryError);
      }
      assert.equal(readCount(), 0);
    });
  });

  it("filters by one decoded work item type", () => {
    withFixture(({ database }) => {
      const expected: Readonly<Record<Exclude<AdminWorkItemType, "ALL">, number>> = {
        FINANCIAL_EXCEPTION: 2,
        LEDGER_CONFLICT: 1,
        NOTIFICATION_FAILURE: 3,
      };
      for (const [type, count] of Object.entries(expected)) {
        const page = adminWorkItemPage(database, {
          type: type as Exclude<AdminWorkItemType, "ALL">,
          cursor: null,
          limit: 20,
        });
        assert.equal(page.items.length, count);
        assert.equal(page.items.every((item) => item.type === type), true);
      }
    });
  });

  it("rejects invalid decoded input before reading the database", () => {
    withFixture(({ database, readCount }) => {
      assert.throws(
        () => adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 0 }),
        /page limit is invalid/,
      );
      assert.throws(
        () => adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 201 }),
        /page limit is invalid/,
      );
      assert.throws(
        () => adminWorkItemPage(database, {
          type: "ALL",
          cursor: { actionableAt: -1, kind: "LEDGER_CONFLICT", itemId: IDS.conflict },
          limit: 10,
        }),
        /cursor is invalid/,
      );
      assert.throws(
        () => adminWorkItemPage(database, {
          type: "ALL",
          cursor: { actionableAt: 1, kind: "LEDGER_CONFLICT", itemId: "not-a-uuid" },
          limit: 10,
        }),
        /cursor is invalid/,
      );
      assert.equal(readCount(), 0);
    });
  });

  for (const type of ["ALL", "FINANCIAL_EXCEPTION", "LEDGER_CONFLICT", "NOTIFICATION_FAILURE"] as const) {
    it("ignores the entire " + type + " scope across pages without changing underlying state", () => {
      withFixture(({ database, connection }) => {
        for (let i = 0; i < 35; i += 1) connection.prepare(
          "INSERT INTO financial_exceptions VALUES (?, 'primary', 'UNMATCHED_CREDIT', NULL, NULL, NULL, 'OPEN', ?)",
        ).run(randomUUID(), 500 + i);
        const before = adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 200 }).items;
        const underlyingBefore = connection.prepare("SELECT * FROM webhook_deliveries ORDER BY delivery_id").all();
        const op = { operation_id: randomUUID(), type };
        const result = ignoreAllAdminWorkItems(database, op, { actorId: "admin", now: 1000 });
        const expected = before.filter((item) => type === "ALL" || item.type === type);
        assert.equal(result.ignored_count, expected.length);
        assert.deepEqual(adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 200 }).items.map(itemIdentity),
          before.filter((item) => type !== "ALL" && item.type !== type).map(itemIdentity));
        const ignored = adminWorkItemPage(database, { type, visibility: "IGNORED", cursor: null, limit: 200 });
        assert.equal(ignored.items.length, expected.length);
        assert.ok(ignored.items.every((item) => item.ignored_at === new Date(1000).toISOString() && item.ignored_by === "admin" && !item.ended));
        assert.deepEqual(connection.prepare("SELECT * FROM webhook_deliveries ORDER BY delivery_id").all(), underlyingBefore);
        assert.equal(Number((connection.prepare("SELECT count(*) AS n FROM admin_work_item_operations WHERE operation_id = ?").get(op.operation_id) as { n: bigint }).n), expected.length);
        assert.equal(connection.prepare("SELECT status FROM ledger_conflicts WHERE conflict_id = ?").get(IDS.conflict)?.status, "OPEN");
        assert.deepEqual(ignoreAllAdminWorkItems(database, op, { actorId: "admin", now: 2000 }), result);
        assert.throws(() => ignoreAllAdminWorkItems(database, { ...op, type: type === "ALL" ? "FINANCIAL_EXCEPTION" : "ALL" }, { actorId: "admin" }),
          (e: unknown) => e instanceof AdminOperationError && e.code === "admin_operation_conflict");
      });
    });
  }

  it("does not swallow new records on retry, persists per-resource ignores through retries, and restores only live items", () => {
    withFixture(({ database, connection }) => {
      const op = { operation_id: randomUUID(), type: "ALL" as const };
      const first = ignoreAllAdminWorkItems(database, op, { actorId: "admin", now: 1000 });
      const added = randomUUID();
      connection.prepare("INSERT INTO financial_exceptions VALUES (?, 'primary', 'UNMATCHED_CREDIT', NULL, NULL, NULL, 'OPEN', 1500)").run(added);
      assert.deepEqual(ignoreAllAdminWorkItems(database, op, { actorId: "admin", now: 2000 }), first);
      assert.deepEqual(adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 200 }).items.map((x) => x.resource_id), [added]);
      for (const status of ["LEASED", "RETRY_WAIT", "DEAD_LETTER"]) {
        connection.prepare("UPDATE webhook_deliveries SET status = ?, updated_at = updated_at + 1 WHERE delivery_id = ?").run(status, IDS.retryNewest);
        assert.equal(adminWorkItemPage(database, { type: "NOTIFICATION_FAILURE", cursor: null, limit: 200 }).items.length, 0);
        assert.equal(adminWorkItemPage(database, { type: "NOTIFICATION_FAILURE", visibility: "IGNORED", cursor: null, limit: 200 }).items.find((x) => x.resource_id === IDS.retryNewest)?.ended, false);
      }
      const restore = { operation_id: randomUUID(), type: "FINANCIAL_EXCEPTION" as const, resource_id: IDS.exceptionLower };
      const restored = restoreAdminWorkItem(database, restore, { actorId: "admin", now: 3000 });
      assert.equal(restored.restored, true);
      assert.ok(adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 200 }).items.some((x) => x.resource_id === IDS.exceptionLower));
      ignoreAllAdminWorkItems(database, { operation_id: randomUUID(), type: "FINANCIAL_EXCEPTION" }, { actorId: "admin", now: 4000 });
      assert.deepEqual(restoreAdminWorkItem(database, restore, { actorId: "admin", now: 5000 }), restored);
      assert.equal(adminWorkItemPage(database, { type: "FINANCIAL_EXCEPTION", cursor: null, limit: 200 }).items.length, 0);
      connection.prepare("UPDATE webhook_deliveries SET status = 'ACKNOWLEDGED' WHERE delivery_id = ?").run(IDS.retryNewest);
      const ended = adminWorkItemPage(database, { type: "ALL", visibility: "IGNORED", cursor: null, limit: 200 }).items.find((x) => x.resource_id === IDS.retryNewest);
      assert.equal(ended?.ended, true);
      assert.throws(() => restoreAdminWorkItem(database, { operation_id: randomUUID(), type: "NOTIFICATION_FAILURE", resource_id: IDS.retryNewest }, { actorId: "admin" }),
        (e: unknown) => e instanceof AdminOperationError && e.code === "work_item_ended");
      connection.prepare("UPDATE webhook_deliveries SET status = 'RETRY_WAIT' WHERE delivery_id = ?").run(IDS.successor);
      assert.ok(adminWorkItemPage(database, { type: "NOTIFICATION_FAILURE", cursor: null, limit: 200 }).items.some((x) => x.resource_id === IDS.successor));
    });
  });

  it("rolls back batch membership, reminder state and audit together on a write failure", () => {
    withFixture(({ database, connection }) => {
      connection.exec("CREATE TRIGGER test_fail_ignore BEFORE INSERT ON admin_work_item_states BEGIN SELECT RAISE(ABORT, 'injected failure'); END");
      assert.throws(() => ignoreAllAdminWorkItems(database, { operation_id: randomUUID(), type: "ALL" }, { actorId: "admin", now: 1000 }), /injected failure/);
      for (const table of ["admin_work_item_states", "admin_work_item_operations", "admin_operation_log", "audit_events", "audit_event_context"]) {
        assert.equal(Number((connection.prepare("SELECT count(*) AS n FROM " + table).get() as { n: bigint }).n), 0);
      }
      assert.equal(adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 200 }).items.length, 6);
    });
  });

  it("paginates ignored history stably and excludes retired debit warnings without rewriting them", () => {
    withFixture(({ database, connection }) => {
      for (const category of ["UNMATCHED_DEBIT", "UNLINKED_REFUND"]) {
        connection.prepare("INSERT INTO financial_exceptions VALUES (?, 'primary', ?, NULL, NULL, NULL, 'OPEN', 700)").run(randomUUID(), category);
      }
      assert.equal(adminWorkItemPage(database, { type: "ALL", cursor: null, limit: 200 }).items.length, 6);
      ignoreAllAdminWorkItems(database, { operation_id: randomUUID(), type: "ALL" }, { actorId: "admin", now: 1000 });
      const seen: string[] = [];
      let cursor: AdminWorkItemCursor | null = null;
      do {
        const page: AdminWorkItemPage = adminWorkItemPage(database, { type: "ALL", visibility: "IGNORED", cursor, limit: 1 });
        seen.push(...page.items.map(itemIdentity)); cursor = page.nextCursor;
      } while (cursor);
      assert.equal(seen.length, 6); assert.equal(new Set(seen).size, 6);
      assert.equal(Number((connection.prepare("SELECT count(*) AS n FROM financial_exceptions WHERE exception_type IN ('UNMATCHED_DEBIT', 'UNLINKED_REFUND') AND status = 'OPEN'").get() as { n: bigint }).n), 2);
    });
  });

  it("exposes an authenticated, filter-bound HTTP cursor contract", async () => {
    const directory = mkdtempSync(join(tmpdir(), "perpay-admin-work-items-http-"));
    const services = await createConfiguredHttpServices({
      directory,
      apiSecret: Buffer.alloc(32, 91).toString("base64url"),
      collectionCodePayload: "https://qr.alipay.com/fkx-admin-work-items-http",
    });
    const projectionConnection = new DatabaseSync(":memory:", { readBigInts: true });
    createSchema(projectionConnection);
    seedFixture(projectionConnection);
    projectionConnection.exec("ALTER TABLE payment_orders ADD COLUMN api_client_id TEXT NOT NULL DEFAULT 'site_a'");
    const projectionDatabase = {
      health: () => services.database.health(),
      instanceId: () => services.database.instanceId(),
      read<T>(operation: (connection: DatabaseSync) => T): T {
        return operation(projectionConnection);
      },
    } as AppDatabase;
    const app = createApp({
      config: services.config,
      database: projectionDatabase,
      identity: services.identity,
      settings: services.settings,
      orders: services.orders,
      startedAt: new Date(0),
    });
    try {
      const anonymous = await app.request("/api/admin/v1/work-items");
      assert.equal(anonymous.status, 401);
      assert.equal(await errorCode(anonymous), "session_invalid");
      assert.equal((await app.request("/api/admin/v1/work-items/summary?api_client_id=site_a")).status, 401);

      const cookie = await login(app);
      const statusResponse = await app.request("/api/admin/v1/system/status", { headers: { cookie } });
      assert.equal(statusResponse.status, 200);
      const status = await statusResponse.json() as { data: { work_items: unknown } };
      assert.deepEqual(status.data.work_items, { total: 6, financial_exceptions: 2, ledger_conflicts: 1, notification_failures: 3 });
      const summary = await app.request("/api/admin/v1/work-items/summary", { headers: { cookie } });
      assert.equal(summary.status, 200);
      assert.equal(summary.headers.get("cache-control"), "no-store");
      assert.deepEqual((await summary.json() as { data: unknown }).data, { total: 6 });
      const first = await app.request("/api/admin/v1/work-items?limit=1", {
        headers: { cookie },
      });
      assert.equal(first.status, 200);
      const firstBody = (await first.json()) as {
        data: Array<Record<string, unknown>>;
        page: { next_cursor: string | null };
      };
      assert.equal(firstBody.data.length, 1);
      assert.equal(firstBody.data[0]?.type, "NOTIFICATION_FAILURE");
      assert.equal(firstBody.data[0]?.resource_id, IDS.retryNewest);
      assert.equal(firstBody.data[0]?.created_at, new Date(100).toISOString());
      assert.equal(firstBody.data[0]?.actionable_at, new Date(401).toISOString());
      assert.equal(
        firstBody.data[0]?.detail_url,
        `/api/admin/v1/webhooks/deliveries/${IDS.retryNewest}`,
      );
      assert.ok(firstBody.page.next_cursor);
      const siteSummary = await app.request("/api/admin/v1/work-items/summary?api_client_id=site_a", { headers: { cookie } });
      assert.equal(siteSummary.status, 200);
      assert.deepEqual((await siteSummary.json() as { data: unknown }).data, { total: 3 });
      for (const query of ["api_client_id=", "api_client_id=bad/site", "api_client_id=site_a&api_client_id=site_b", "limit=1", "q=ignored"]) {
        assert.equal((await app.request("/api/admin/v1/work-items/summary?" + query, { headers: { cookie } })).status, 422, query);
      }
      const scopedResponse = await app.request("/api/admin/v1/work-items?api_client_id=site_a&limit=1", { headers: { cookie } });
      assert.equal(scopedResponse.status, 200);
      const scoped = await scopedResponse.json() as { page: { next_cursor: string } };
      assert.ok(scoped.page.next_cursor);
      assert.equal((await app.request("/api/admin/v1/work-items?api_client_id=site_b&cursor=" + encodeURIComponent(scoped.page.next_cursor), { headers: { cookie } })).status, 422);
      assert.equal((await app.request("/api/admin/v1/work-items?api_client_id=site_a&api_client_id=site_b", { headers: { cookie } })).status, 422);

      const seen = [String(firstBody.data[0]?.resource_id)];
      let cursor: string | null = firstBody.page.next_cursor;
      while (cursor !== null) {
        const response = await app.request(
          `/api/admin/v1/work-items?limit=1&cursor=${encodeURIComponent(cursor)}`,
          { headers: { cookie } },
        );
        assert.equal(response.status, 200);
        const page = (await response.json()) as {
          data: Array<Record<string, unknown>>;
          page: { next_cursor: string | null };
        };
        assert.equal(page.data.length, 1);
        seen.push(String(page.data[0]?.resource_id));
        cursor = page.page.next_cursor;
      }
      assert.deepEqual(seen, [
        IDS.retryNewest,
        IDS.retrySameTime,
        IDS.conflict,
        IDS.exceptionHigher,
        IDS.exceptionLower,
        IDS.deadLetter,
      ]);
      assert.equal(new Set(seen).size, seen.length);

      type WorkPage = { data: Array<{ resource_id: string }>; page: { next_cursor: string | null } };
      const priorityPage = async (parameters: string) => {
        const response = await app.request("/api/admin/v1/work-items?sort_by=priority&" + parameters, { headers: { cookie } });
        assert.equal(response.status, 200);
        return await response.json() as WorkPage;
      };
      const priorityFirst = await priorityPage("limit=1");
      assert.equal(priorityFirst.data[0]?.resource_id, IDS.conflict);
      assert.ok(priorityFirst.page.next_cursor);
      const prioritySeen = priorityFirst.data.map((item) => item.resource_id);
      let priorityCursor: string | null = priorityFirst.page.next_cursor;
      while (priorityCursor !== null) {
        const page = await priorityPage("limit=1&cursor=" + encodeURIComponent(priorityCursor));
        prioritySeen.push(...page.data.map((item) => item.resource_id));
        assert.ok(prioritySeen.length <= 6, "Priority cursor must advance to the next item");
        priorityCursor = page.page.next_cursor;
      }
      assert.deepEqual(prioritySeen, [IDS.conflict, IDS.exceptionHigher, IDS.exceptionLower, IDS.deadLetter, IDS.retryNewest, IDS.retrySameTime]);
      const sitePriority = await priorityPage("api_client_id=site_a&limit=1");
      assert.ok(sitePriority.page.next_cursor);
      assert.equal(sitePriority.data[0]?.resource_id, IDS.deadLetter);
      for (const parameters of [
        "sort_by=actionable_at&cursor=" + priorityFirst.page.next_cursor,
        "sort_by=priority&cursor=" + firstBody.page.next_cursor,
        "sort_by=priority&sort_order=asc&cursor=" + priorityFirst.page.next_cursor,
        "sort_by=priority&type=NOTIFICATION_FAILURE&cursor=" + priorityFirst.page.next_cursor,
        "sort_by=priority&q=transport&cursor=" + priorityFirst.page.next_cursor,
        "sort_by=priority&api_client_id=site_b&cursor=" + sitePriority.page.next_cursor,
        "sort_by=priority&cursor=" + sitePriority.page.next_cursor,
        "sort_by=priority&visibility=IGNORED",
      ]) {
        const response = await app.request("/api/admin/v1/work-items?" + parameters, { headers: { cookie } });
        assert.equal(response.status, 422, parameters);
        assert.equal(await errorCode(response), "validation_failed");
      }
      const malformed = JSON.parse(Buffer.from(priorityFirst.page.next_cursor, "base64url").toString("utf8")) as [string, string, string, number, string[]];
      malformed[4][0] = "2";
      const invalidPriority = await app.request("/api/admin/v1/work-items?sort_by=priority&cursor=" + Buffer.from(JSON.stringify(malformed)).toString("base64url"), { headers: { cookie } });
      assert.equal(invalidPriority.status, 422);
      assert.equal(await errorCode(invalidPriority), "validation_failed");
      for (const parts of [
        ["perpay:admin-work-items:v1", "ALL", "401", "NOTIFICATION_FAILURE", IDS.retryNewest],
        ["perpay:admin-work-items:v2", "ALL", "ACTIVE", "401", "NOTIFICATION_FAILURE", IDS.retryNewest],
      ]) {
        const legacyCursor = Buffer.from(parts.join("\n")).toString("base64url");
        const response = await app.request("/api/admin/v1/work-items?cursor=" + legacyCursor, { headers: { cookie } });
        assert.equal(response.status, 422);
        assert.equal(await errorCode(response), "validation_failed");
      }

      const financial = await app.request(
        "/api/admin/v1/work-items?type=FINANCIAL_EXCEPTION",
        { headers: { cookie } },
      );
      assert.equal(financial.status, 200);
      const financialBody = (await financial.json()) as {
        data: Array<Record<string, unknown>>;
      };
      assert.equal(financialBody.data.length, 2);
      assert.equal(financialBody.data.every((item) => item.type === "FINANCIAL_EXCEPTION"), true);
      assert.equal(financialBody.data.every((item) => item.status === "OPEN"), true);

      const wrongVisibility = await app.request("/api/admin/v1/work-items?visibility=IGNORED&cursor=" + encodeURIComponent(firstBody.page.next_cursor!), { headers: { cookie } });
      assert.equal(wrongVisibility.status, 422);
      const rebound = await app.request(
        "/api/admin/v1/work-items?type=NOTIFICATION_FAILURE&limit=1" +
          `&cursor=${encodeURIComponent(firstBody.page.next_cursor!)}`,
        { headers: { cookie } },
      );
      assert.equal(rebound.status, 422);
      assert.equal(await errorCode(rebound), "validation_failed");

      for (const query of [
        "type=UNKNOWN",
        "limit=0",
        "limit=201",
        "type=ALL&type=ALL",
        "cursor=not-a-canonical-cursor",
        "unknown=value",
      ]) {
        const invalid = await app.request(`/api/admin/v1/work-items?${query}`, {
          headers: { cookie },
        });
        assert.equal(invalid.status, 422, query);
        assert.equal(await errorCode(invalid), "validation_failed");
      }
      // A failed reminder query must never be reported as an empty queue.
      projectionConnection.exec("DROP TABLE admin_work_item_states");
      const failedSummary = await app.request("/api/admin/v1/work-items/summary?api_client_id=site_a", { headers: { cookie } });
      assert.equal(failedSummary.status, 500);
      assert.equal(await errorCode(failedSummary), "internal_error");
      const failedStatus = await app.request("/api/admin/v1/system/status", { headers: { cookie } });
      assert.equal(failedStatus.status, 200);
      assert.equal((await failedStatus.json() as { data: { work_items: unknown } }).data.work_items, null);
    } finally {
      projectionConnection.close();
      services.database.close();
      rmSync(directory, { recursive: true, force: true });
    }
  });

  it("checks each selected resource again before replay in a website workspace", () => {
    withSiteWorkItemsFixture(({ database, connection }) => {
      const context = { actorId: "admin", expectedClientId: "site_a", now: 4000 };
      const input = {
        operation_id: randomUUID(), api_client_id: "site_a",
        items: [
          { type: "NOTIFICATION_FAILURE" as const, resource_id: IDS.retryNewest },
          { type: "FINANCIAL_EXCEPTION" as const, resource_id: IDS.exceptionLower },
        ],
      };
      const result = ignoreSelectedAdminWorkItems(database, input, context);
      assert.equal(result.ignored_count, 2);
      const before = adminOperationSnapshot(connection);
      connection.prepare("UPDATE payment_orders SET api_client_id = 'site_b' WHERE order_id = ?").run(IDS.orderLinked);
      assert.throws(
        () => ignoreSelectedAdminWorkItems(database, input, context),
        (error: unknown) => error instanceof AdminOperationError && error.code === "order_not_found",
      );
      assert.deepEqual(adminOperationSnapshot(connection), before);
    });
  });

  it("ignores explicitly selected work items idempotently and rejects invalid, ended, duplicate, or out-of-scope targets", () => {
    withSiteWorkItemsFixture(({ database, connection }) => {
      const selectedOp = {
        operation_id: randomUUID(),
        items: [
          { type: "NOTIFICATION_FAILURE" as const, resource_id: IDS.retryNewest },
          { type: "FINANCIAL_EXCEPTION" as const, resource_id: IDS.exceptionLower },
        ],
      };
      const first = ignoreSelectedAdminWorkItems(database, selectedOp, { actorId: "admin", now: 4000 });
      assert.equal(first.ignored_count, 2);
      assert.equal(first.type, "ALL");
      assert.deepEqual(first.items, [
        { type: "FINANCIAL_EXCEPTION", resource_id: IDS.exceptionLower },
        { type: "NOTIFICATION_FAILURE", resource_id: IDS.retryNewest },
      ]);
      assert.equal(adminWorkItemSummary(database).total, 4);

      // Replaying the same operation_id (even with reversed input order) returns cached result without side effects.
      const beforeReplay = adminOperationSnapshot(connection);
      assert.deepEqual(
        ignoreSelectedAdminWorkItems(
          database,
          { ...selectedOp, items: [...selectedOp.items].reverse() },
          { actorId: "admin", now: 5000 },
        ),
        first,
      );
      assert.deepEqual(adminOperationSnapshot(connection), beforeReplay);

      // Selecting one already-ignored item + one active item ignores only the remaining active item.
      const partial = ignoreSelectedAdminWorkItems(
        database,
        {
          operation_id: randomUUID(),
          items: [
            { type: "FINANCIAL_EXCEPTION", resource_id: IDS.exceptionLower },
            { type: "LEDGER_CONFLICT", resource_id: IDS.conflict },
          ],
        },
        { actorId: "admin", now: 6000 },
      );
      assert.equal(partial.ignored_count, 1);
      assert.equal(adminWorkItemSummary(database).total, 3);

      // Reject nonexistent, ended, never-failed PENDING, wrong-site, and duplicate targets without recording an operation.
      const beforeRejects = adminOperationSnapshot(connection);
      assert.throws(
        () =>
          ignoreSelectedAdminWorkItems(
            database,
            { operation_id: randomUUID(), items: [{ type: "FINANCIAL_EXCEPTION", resource_id: randomUUID() }] },
            { actorId: "admin", now: 7000 },
          ),
        (err: unknown) => err instanceof AdminOperationError && err.status === 404 && err.code === "work_item_not_found",
      );
      assert.throws(
        () =>
          ignoreSelectedAdminWorkItems(
            database,
            { operation_id: randomUUID(), items: [{ type: "NOTIFICATION_FAILURE", resource_id: IDS.excludedAcknowledged }] },
            { actorId: "admin", now: 7000 },
          ),
        (err: unknown) => err instanceof AdminOperationError && err.status === 409 && err.code === "work_item_ended",
      );
      assert.throws(
        () =>
          ignoreSelectedAdminWorkItems(
            database,
            { operation_id: randomUUID(), items: [{ type: "NOTIFICATION_FAILURE", resource_id: IDS.excludedPending }] },
            { actorId: "admin", now: 7000 },
          ),
        (err: unknown) => err instanceof AdminOperationError && err.status === 404 && err.code === "work_item_not_found",
      );
      assert.throws(
        () =>
          ignoreSelectedAdminWorkItems(
            database,
            { operation_id: randomUUID(), api_client_id: "site_a", items: [{ type: "NOTIFICATION_FAILURE", resource_id: IDS.deadLetter }] },
            { actorId: "admin", expectedClientId: "site_a", now: 7000 },
          ),
        (err: unknown) => err instanceof AdminOperationError && err.status === 404 && err.code === "order_not_found",
      );
      assert.throws(
        () =>
          ignoreSelectedAdminWorkItems(
            database,
            {
              operation_id: randomUUID(),
              items: [
                { type: "LEDGER_CONFLICT", resource_id: IDS.conflict },
                { type: "LEDGER_CONFLICT", resource_id: IDS.conflict },
              ],
            },
            { actorId: "admin", now: 7000 },
          ),
      );
      // Single-item ignore via ignoreAllAdminWorkItems(resource_id) enforces the same target checks.
      assert.throws(
        () =>
          ignoreAllAdminWorkItems(
            database,
            { operation_id: randomUUID(), type: "FINANCIAL_EXCEPTION", resource_id: randomUUID() },
            { actorId: "admin", now: 7000 },
          ),
        (err: unknown) => err instanceof AdminOperationError && err.status === 404 && err.code === "work_item_not_found",
      );
      assert.throws(
        () =>
          ignoreAllAdminWorkItems(
            database,
            { operation_id: randomUUID(), type: "NOTIFICATION_FAILURE", resource_id: IDS.excludedAcknowledged },
            { actorId: "admin", now: 7000 },
          ),
        (err: unknown) => err instanceof AdminOperationError && err.status === 409 && err.code === "work_item_ended",
      );
      assert.deepEqual(adminOperationSnapshot(connection), beforeRejects);
    });
  });

  it("keeps retrying LEASED failures actionable, rejects never-failed PENDING/LEASED restore, excludes SANDBOX failures, and accepts dotted site cursors", () => {
    withFixture(({ database, connection }) => {
      // Simulate IDS.retryNewest being leased for its next retry attempt (attempt_count >= 1, last_error_code IS NOT NULL).
      connection.prepare("UPDATE webhook_deliveries SET status = 'LEASED', attempt_count = 2 WHERE delivery_id = ?").run(IDS.retryNewest);
      const activeWhileLeased = adminWorkItemPage(database, { type: "NOTIFICATION_FAILURE", cursor: null, limit: 20 });
      assert.ok(activeWhileLeased.items.some((item) => item.resource_id === IDS.retryNewest && item.type === "NOTIFICATION_FAILURE" && item.status === "LEASED"));
      assert.equal(activeWhileLeased.items.some((item) => item.resource_id === IDS.excludedLeased), false);

      // Ignoring and restoring while LEASED for retry works seamlessly.
      const ignored = ignoreSelectedAdminWorkItems(
        database,
        { operation_id: randomUUID(), items: [{ type: "NOTIFICATION_FAILURE", resource_id: IDS.retryNewest }] },
        { actorId: "admin", now: 4000 },
      );
      assert.equal(ignored.ignored_count, 1);
      const restored = restoreAdminWorkItem(
        database,
        { operation_id: randomUUID(), type: "NOTIFICATION_FAILURE", resource_id: IDS.retryNewest },
        { actorId: "admin", now: 5000 },
      );
      assert.equal(restored.restored, true);

      // Never-failed PENDING and first-attempt LEASED (last_error_code IS NULL) cannot be restored.
      for (const nonFailedId of [IDS.excludedPending, IDS.excludedLeased]) {
        assert.throws(
          () => restoreAdminWorkItem(database, { operation_id: randomUUID(), type: "NOTIFICATION_FAILURE", resource_id: nonFailedId }, { actorId: "admin", now: 6000 }),
          (err: unknown) => err instanceof AdminOperationError && err.status === 404 && err.code === "work_item_not_found",
        );
      }

      // Historical SANDBOX deliveries are treated as ended and excluded from active work items.
      connection.prepare("UPDATE webhook_targets SET order_id = ? WHERE target_id = 'fixture-native'").run(IDS.orderLinked);
      connection.prepare("INSERT INTO provider_account_bindings(provider_account_key, provider_endpoint) VALUES ('generation-2', ?)").run(SANDBOX_PROVIDER_ENDPOINT);
      const afterSandbox = adminWorkItemPage(database, { type: "NOTIFICATION_FAILURE", cursor: null, limit: 20 });
      assert.equal(afterSandbox.items.some((item) => item.resource_id === IDS.retryNewest), false);
      assert.equal(afterSandbox.items.some((item) => item.resource_id === IDS.retrySameTime), false);

      // Dotted site client_id keys round-trip cleanly through list cursors.
      const encoded = encodeListCursor("sites-overview", ["work_items", "desc"], { value: 3, keys: ["shop.example.com"] });
      assert.ok(encoded);
      assert.deepEqual(
        decodeListCursor(encoded, "sites-overview", ["work_items", "desc"], "number", 1),
        { value: 3, keys: ["shop.example.com"] },
      );
    });
  });
});

async function login(app: ReturnType<typeof createApp>): Promise<string> {
  const response = await loginResponse(app);
  return response.headers.getSetCookie()
    .map((value) => value.split(";", 1)[0])
    .join("; ");
}

function withFixture(
  operation: (context: {
    readonly database: AppDatabase;
    readonly readCount: () => number;
    readonly connection: DatabaseSync;
  }) => void,
): void {
  const connection = new DatabaseSync(":memory:", { readBigInts: true });
  let reads = 0;
  const database = {
    read<T>(read: (databaseConnection: DatabaseSync) => T): T {
      reads += 1;
      return read(connection);
    },
    write<T>(operation: (connection: DatabaseSync) => T): T {
      connection.exec("BEGIN IMMEDIATE");
      try { const result = operation(connection); connection.exec("COMMIT"); return result; }
      catch (error) { connection.exec("ROLLBACK"); throw error; }
    },
  } as AppDatabase;
  try {
    createSchema(connection);
    seedFixture(connection);
    operation({ database, connection, readCount: () => reads });
  } finally {
    connection.close();
  }
}

function withSiteWorkItemsFixture(operation: Parameters<typeof withFixture>[0]): void {
  withFixture((context) => {
    context.connection.exec("ALTER TABLE payment_orders ADD COLUMN api_client_id TEXT NOT NULL DEFAULT 'site_a'");
    context.connection.prepare("UPDATE payment_orders SET api_client_id = 'site_b' WHERE order_id = ?").run(IDS.orderFallback);
    context.connection.exec("INSERT INTO payment_orders(order_id, collection_profile_id, api_client_id) VALUES ('order-exception-lower', 'profile-linked', 'site_a')");
    operation(context);
  });
}

function adminOperationSnapshot(connection: DatabaseSync) {
  return {
    operations: connection.prepare("SELECT * FROM admin_operation_log ORDER BY operation_id").all(),
    members: connection.prepare("SELECT * FROM admin_work_item_operations ORDER BY operation_id, kind, item_id").all(),
    states: connection.prepare("SELECT * FROM admin_work_item_states ORDER BY kind, item_id").all(),
    audit: connection.prepare("SELECT * FROM audit_events ORDER BY sequence").all(),
    contexts: connection.prepare("SELECT * FROM audit_event_context ORDER BY rowid").all(),
  };
}

function createSchema(connection: DatabaseSync): void {
  connection.exec(`
    CREATE TABLE financial_exceptions (
      exception_id TEXT PRIMARY KEY,
      provider_account_key TEXT NOT NULL,
      exception_type TEXT NOT NULL,
      ledger_entry_id TEXT,
      order_id TEXT,
      candidate_id TEXT,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE ledger_conflicts (
      conflict_id TEXT PRIMARY KEY,
      provider_account_key TEXT NOT NULL,
      conflict_type TEXT NOT NULL,
      existing_ledger_entry_id TEXT,
      external_event_id TEXT,
      status TEXT NOT NULL,
      created_at INTEGER NOT NULL
    );
    CREATE TABLE collection_profiles (
      profile_id TEXT PRIMARY KEY,
      provider_account_key TEXT NOT NULL
    );
    CREATE TABLE collection_profile_provider_accounts (
      profile_id TEXT PRIMARY KEY,
      provider_account_key TEXT NOT NULL
    );
    CREATE TABLE provider_account_bindings (
      provider_account_key TEXT PRIMARY KEY,
      provider_endpoint TEXT NOT NULL
    );
    CREATE TABLE payment_orders (
      order_id TEXT PRIMARY KEY,
      collection_profile_id TEXT NOT NULL,
      merchant_order_no TEXT NOT NULL DEFAULT 'fixture-merchant',
      product_name TEXT NOT NULL DEFAULT 'Fixture order',
      requested_amount_cents INTEGER NOT NULL DEFAULT 1000,
      payable_amount_cents INTEGER NOT NULL DEFAULT 1001,
      received_amount_cents INTEGER,
      payment_status TEXT NOT NULL DEFAULT 'UNPAID'
    );
    CREATE TABLE order_events (
      order_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      occurred_at INTEGER NOT NULL
    );
    CREATE TABLE outbox_events (
      outbox_event_id TEXT PRIMARY KEY,
      aggregate_id TEXT NOT NULL,
      event_type TEXT NOT NULL,
      financial_operation_id TEXT
    );
    CREATE TABLE payment_matches (
      payment_match_id TEXT PRIMARY KEY,
      created_by_operation_id TEXT NOT NULL,
      status TEXT NOT NULL
    );
    CREATE TABLE webhook_targets (
      target_id TEXT PRIMARY KEY,
      order_id TEXT,
      target_format TEXT NOT NULL,
      target_url TEXT NOT NULL
    );
    CREATE TABLE webhook_deliveries (
      delivery_id TEXT PRIMARY KEY,
      outbox_event_id TEXT NOT NULL,
      target_id TEXT NOT NULL,
      predecessor_delivery_id TEXT,
      status TEXT NOT NULL,
      attempt_count INTEGER NOT NULL,
      next_attempt_at INTEGER NOT NULL,
      last_error_code TEXT,
      dead_lettered_at INTEGER,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    );
  `);
  const template = new DatabaseSync(":memory:");
  try {
    template.exec(BASELINE_V53_SQL);
    const objects = template.prepare(`
      SELECT sql FROM sqlite_schema
       WHERE sql IS NOT NULL
         AND tbl_name IN ('audit_events', 'audit_event_context', 'admin_operation_log', 'admin_work_item_operations', 'admin_work_item_states', 'admin_refund_marks', 'admin_refund_mark_events')
       ORDER BY CASE type WHEN 'table' THEN 1 WHEN 'index' THEN 2 WHEN 'trigger' THEN 3 ELSE 4 END, name
    `).all() as Array<{ sql: string }>;
    for (const object of objects) connection.exec(`${object.sql};`);
  } finally {
    template.close();
  }
}

function seedFixture(connection: DatabaseSync): void {
  const insertException = connection.prepare(`
    INSERT INTO financial_exceptions(
      exception_id, provider_account_key, exception_type, ledger_entry_id,
      order_id, candidate_id, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertException.run(
    IDS.exceptionLower, "primary", "UNMATCHED_CREDIT", "ledger-exception-lower",
    "order-exception-lower", null, "OPEN", 300,
  );
  insertException.run(
    IDS.exceptionHigher, "generation-2", "AMBIGUOUS_MATCH", "ledger-exception-higher",
    "order-exception-higher", "candidate-higher", "OPEN", 300,
  );
  insertException.run(
    "00000000-0000-4000-8000-00000000000e", "primary", "AMOUNT_MISMATCH", null,
    null, null, "RESOLVED", 500,
  );

  const insertConflict = connection.prepare(`
    INSERT INTO ledger_conflicts(
      conflict_id, provider_account_key, conflict_type, existing_ledger_entry_id,
      external_event_id, status, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  insertConflict.run(
    IDS.conflict, "archived-generation", "DUPLICATE_EXTERNAL_ID",
    "ledger-conflict", "external-conflict", "OPEN", 300,
  );
  insertConflict.run(
    "00000000-0000-4000-8000-00000000000f", "primary", "INVALID_SHAPE",
    null, null, "IGNORED", 600,
  );

  connection.prepare(
    "INSERT INTO collection_profiles(profile_id, provider_account_key) VALUES (?, ?)",
  ).run("profile-linked", "primary");
  connection.prepare(
    "INSERT INTO collection_profile_provider_accounts(profile_id, provider_account_key) VALUES (?, ?)",
  ).run("profile-linked", "generation-2");
  connection.prepare(
    "INSERT INTO collection_profiles(profile_id, provider_account_key) VALUES (?, ?)",
  ).run("profile-fallback", "legacy-generation");
  connection.prepare(
    "INSERT INTO payment_orders(order_id, collection_profile_id, payment_status) VALUES (?, ?, 'CONFIRMED')",
  ).run(IDS.orderLinked, "profile-linked");
  connection.prepare(
    "INSERT INTO payment_orders(order_id, collection_profile_id, payment_status) VALUES (?, ?, 'DISPUTED')",
  ).run(IDS.orderFallback, "profile-fallback");
  connection.prepare(
    "INSERT INTO outbox_events(outbox_event_id, aggregate_id, event_type, financial_operation_id) VALUES (?, ?, ?, ?)",
  ).run("outbox-linked", IDS.orderLinked, "PAYMENT_CONFIRMED", "op-linked");
  connection.prepare(
    "INSERT INTO payment_matches(payment_match_id, created_by_operation_id, status) VALUES (?, ?, 'SETTLED')",
  ).run("match-linked", "op-linked");
  connection.prepare(
    "INSERT INTO outbox_events(outbox_event_id, aggregate_id, event_type) VALUES (?, ?, ?)",
  ).run("outbox-fallback", IDS.orderFallback, "PAYMENT_DISPUTED");

  connection.prepare(
    "INSERT INTO webhook_targets(target_id, target_format, target_url) VALUES (?, 'NATIVE_JSON_V2', ?)",
  ).run("fixture-native", "https://shop.example.com/notify");

  const insertDelivery = connection.prepare(`
    INSERT INTO webhook_deliveries(
      delivery_id, outbox_event_id, target_id, predecessor_delivery_id, status, attempt_count,
      next_attempt_at, last_error_code, dead_lettered_at, created_at, updated_at
    ) VALUES (?, ?, 'fixture-native', ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  insertDelivery.run(
    IDS.retryNewest, "outbox-linked", null, "RETRY_WAIT", 1,
    450, "transport_timeout", null, 100, 401,
  );
  insertDelivery.run(
    IDS.retrySameTime, "outbox-linked", null, "RETRY_WAIT", 2,
    460, "http_server_error", null, 300, 302,
  );
  insertDelivery.run(
    IDS.deadLetter, "outbox-fallback", null, "DEAD_LETTER", 3,
    250, "maximum_attempts_exceeded", 251, 250, 251,
  );
  insertDelivery.run(
    IDS.supersededDeadLetter, "outbox-linked", null, "DEAD_LETTER", 3,
    500, "maximum_attempts_exceeded", 501, 500, 501,
  );
  insertDelivery.run(
    IDS.successor, "outbox-linked", IDS.supersededDeadLetter, "PENDING", 0,
    502, null, null, 502, 502,
  );
  insertDelivery.run(
    IDS.excludedPending, "outbox-linked", null, "PENDING", 0,
    700, null, null, 700, 700,
  );
  insertDelivery.run(
    IDS.excludedLeased, "outbox-linked", null, "LEASED", 1,
    700, null, null, 700, 700,
  );
  insertDelivery.run(
    IDS.excludedAcknowledged, "outbox-linked", null, "ACKNOWLEDGED", 1,
    700, null, null, 700, 700,
  );
}

function itemIdentity(item: AdminWorkItem): string {
  return `${item.type}:${item.resource_id}`;
}

function requireItem<K extends AdminWorkItem["type"]>(
  items: readonly AdminWorkItem[],
  itemId: string,
  kind: K,
): Extract<AdminWorkItem, { readonly type: K }> {
  const item = items.find((candidate) => candidate.resource_id === itemId && candidate.type === kind);
  assert.ok(item);
  return item as Extract<AdminWorkItem, { readonly type: K }>;
}
