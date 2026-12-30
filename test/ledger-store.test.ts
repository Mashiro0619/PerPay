import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { AppDatabase } from "../src/database/database.ts";
import type { AccountLogDetail } from "../src/infrastructure/alipay/types.ts";
import {
  conflictFingerprint,
  pageVariantConflictFingerprint,
  payloadFingerprint,
  requestFingerprint,
  responseFingerprint,
  LedgerConflictError,
  type AccountLogPageInput,
  type IngestSegment,
  type RawPageEvidence,
} from "../src/ledger/model.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { adminWorkItemPage, ignoreAllAdminWorkItems } from "../src/http/admin-work-items.ts";

const WINDOW = { start: "2026-08-14 00:00:00", end: "2026-08-14 01:00:00" } as const;
const STARTED_AT = 1_800_000_000_000;
const PROVIDER_IDENTITY = {
  providerAccountKey: "primary",
  providerKind: "alipay",
  endpoint: "https://openapi.alipay.com",
  externalAccountId: "2026000000000000",
} as const;

describe("LedgerStore segment ingestion", () => {
  it("binds the primary namespace to its platform identity on first use", async () => {
    await withUnboundLedgerStore(async ({ database, store }) => {
      const binding = store.bindProviderIdentity(PROVIDER_IDENTITY, STARTED_AT);

      assert.deepEqual(binding, {
        ...PROVIDER_IDENTITY,
        identityFingerprintVersion: 1,
        identityFingerprint: binding.identityFingerprint,
        boundAt: STARTED_AT,
      });
      assert.equal(
        binding.identityFingerprint,
        "29622d2cc9d537f8b054f90cffef34d4ec6f6c884b3a53de10dcb12896fe4446",
      );
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT COUNT(*) AS count FROM provider_account_bindings",
        ).get() as { count: bigint }).count)),
        1,
      );
      assert.deepEqual(store.activeProviderIdentity(), {
        ...binding,
        activationId: store.activeProviderIdentity()?.activationId,
        sequence: 1,
        previousProviderAccountKey: null,
        activatedAt: STARTED_AT,
        reason: "CONFIG_SYNC",
      });
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("reuses an identical binding and ignores key rotation metadata", async () => {
    await withUnboundLedgerStore(async ({ database, store }) => {
      const firstIdentity = {
        ...PROVIDER_IDENTITY,
        applicationKeyFingerprint: "a".repeat(64),
        platformKeyFingerprint: "b".repeat(64),
      };
      const rotatedIdentity = {
        ...PROVIDER_IDENTITY,
        applicationKeyFingerprint: "c".repeat(64),
        platformKeyFingerprint: "d".repeat(64),
      };
      const first = store.bindProviderIdentity(firstIdentity, STARTED_AT);
      const repeated = store.bindProviderIdentity(rotatedIdentity, STARTED_AT + 1_000);

      assert.deepEqual(repeated, first);
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT COUNT(*) AS count FROM provider_account_bindings",
        ).get() as { count: bigint }).count)),
        1,
      );
    });
  });

  it("activates isolated provider generations and keeps their history append-only", async () => {
    await withUnboundLedgerStore(async ({ database, store }) => {
      store.bindProviderIdentity(PROVIDER_IDENTITY, STARTED_AT);
      const nextIdentity = {
        providerAccountKey: "account:2026-08-sandbox",
        providerKind: "alipay",
        endpoint: "https://openapi-sandbox.dl.alipaydev.com",
        externalAccountId: "2026000000000001",
      } as const;
      const next = store.bindProviderIdentity(nextIdentity, STARTED_AT + 1_000);
      const active = store.activeProviderIdentity();

      assert.deepEqual(active, {
        ...next,
        activationId: active?.activationId,
        sequence: 2,
        previousProviderAccountKey: "primary",
        activatedAt: STARTED_AT + 1_000,
        reason: "CONFIG_SYNC",
      });
      assert.match(active?.activationId ?? "", /^[0-9a-f-]{36}$/);
      assert.deepEqual(
        database.read((connection) => connection.prepare(
          `SELECT sequence, provider_account_key, previous_provider_account_key, reason
             FROM provider_account_activations
            ORDER BY sequence`,
        ).all().map((row) => ({ ...row }))),
        [
          {
            sequence: 1n,
            provider_account_key: "primary",
            previous_provider_account_key: null,
            reason: "CONFIG_SYNC",
          },
          {
            sequence: 2n,
            provider_account_key: nextIdentity.providerAccountKey,
            previous_provider_account_key: "primary",
            reason: "CONFIG_SYNC",
          },
        ],
      );
      assert.throws(
        () => store.startIngestRun({
          ...WINDOW,
          providerAccountKey: "primary",
          pageSize: 1,
          now: STARTED_AT + 2_000,
        }),
        /must be active before ledger ingestion/,
      );
      assert.equal(
        store.startIngestRun({
          ...WINDOW,
          providerAccountKey: nextIdentity.providerAccountKey,
          pageSize: 1,
          now: STARTED_AT + 2_000,
        }).providerAccountKey,
        nextIdentity.providerAccountKey,
      );
    });
  });

  it("rolls an account change back while the active generation is ingesting", async () => {
    await withUnboundLedgerStore(async ({ database, store }) => {
      store.bindProviderIdentity(PROVIDER_IDENTITY, STARTED_AT);
      store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 1_000 });

      assert.throws(
        () => store.bindProviderIdentity({
          ...PROVIDER_IDENTITY,
          providerAccountKey: "account:next",
          externalAccountId: "2026000000000001",
        }, STARTED_AT + 2_000),
        /must finish before changing account generation/,
      );
      assert.equal(store.activeProviderIdentity()?.providerAccountKey, "primary");
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT COUNT(*) AS count FROM provider_account_bindings",
        ).get() as { count: bigint }).count)),
        1,
      );
    });
  });

  it("rejects changing the provider endpoint for the bound namespace", async () => {
    await withUnboundLedgerStore(async ({ store }) => {
      store.bindProviderIdentity(PROVIDER_IDENTITY, STARTED_AT);
      assert.throws(
        () => store.bindProviderIdentity({
          ...PROVIDER_IDENTITY,
          endpoint: "https://openapi-sandbox.dl.alipaydev.com",
        }, STARTED_AT + 1_000),
        /does not match the existing account binding/,
      );
    });
  });

  it("rejects changing the external account ID for the bound namespace", async () => {
    await withUnboundLedgerStore(async ({ store }) => {
      store.bindProviderIdentity(PROVIDER_IDENTITY, STARTED_AT);
      assert.throws(
        () => store.bindProviderIdentity({
          ...PROVIDER_IDENTITY,
          externalAccountId: "2026000000000001",
        }, STARTED_AT + 1_000),
        /does not match the existing account binding/,
      );
    });
  });

  it("keeps provider bindings immutable and detects fingerprint damage", async () => {
    await withUnboundLedgerStore(async ({ database, store }) => {
      store.bindProviderIdentity(PROVIDER_IDENTITY, STARTED_AT);
      assert.throws(
        () => database.write((connection) => connection.prepare(
          "UPDATE provider_account_bindings SET external_account_id = 'changed'",
        ).run()),
        /immutable/,
      );
      assert.throws(
        () => database.write((connection) => connection.prepare(
          "DELETE FROM provider_account_bindings",
        ).run()),
        /cannot be deleted/,
      );

      const updateTrigger = database.read((connection) => connection.prepare(
        `SELECT sql FROM sqlite_schema
          WHERE type = 'trigger' AND name = 'provider_account_bindings_no_update'`,
      ).get() as { sql: string });
      database.write((connection) => {
        connection.exec("DROP TRIGGER provider_account_bindings_no_update");
        connection.prepare(
          `UPDATE provider_account_bindings
              SET identity_fingerprint =
                CASE substr(identity_fingerprint, 1, 1)
                  WHEN '0' THEN '1' || substr(identity_fingerprint, 2)
                  ELSE '0' || substr(identity_fingerprint, 2)
                END`,
        ).run();
        connection.exec(updateTrigger.sql);
      });

      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.equal(integrity.domainViolations, 1);
      assert.equal(integrity.ok, false);
    });
  });

  it("rejects ingest startup until the provider account is bound", async () => {
    await withUnboundLedgerStore(async ({ database, store }) => {
      assert.throws(
        () => store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT }),
        /must be bound before ledger ingestion/,
      );
      assert.equal(store.getCursor(), null);
      assert.deepEqual(databaseCounts(database), {
        pages: 0,
        events: 0,
        entries: 0,
        observations: 0,
        segments: 0,
      });
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT COUNT(*) AS count FROM ingest_runs",
        ).get() as { count: bigint }).count)),
        0,
      );
    });
  });

  it("splits an oversized root and atomically completes the run after every leaf", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 2, now: STARTED_AT });
      const root = requiredSegment(store.getNextPendingSegment(run.ingestRunId));
      const probeBody = Buffer.from([0, 1, 2, 255]);
      const split = store.recordSegmentPage({
        ingestRunId: run.ingestRunId,
        ingestSegmentId: root.ingestSegmentId,
        page: page(1, 3, true, [
          detail("probe-1", "1.00", "CREDIT", "2026-08-14 00:01:00"),
          detail("probe-2", "2.00", "CREDIT", "2026-08-14 00:02:00"),
        ], 2),
        evidence: evidence(probeBody),
        now: STARTED_AT + 1_000,
      });

      assert.equal(split.kind, "split");
      assert.deepEqual(
        split.children.map((segment) => [segment.windowStart, segment.windowEnd]),
        [
          ["2026-08-14 00:00:00", "2026-08-14 00:30:00"],
          ["2026-08-14 00:30:00", "2026-08-14 01:00:00"],
        ],
      );
      assert.equal(store.listLedgerEntries().length, 0, "probe details must not enter the ledger");
      assert.equal(split.cursor.complete, false);
      assert.equal(split.cursor.nextPageNo, 1);
      assert.equal(split.run.status, "RUNNING");
      assert.equal(split.page.responseFingerprint, responseFingerprint(probeBody));

      const leftResult = store.recordSegmentPage({
        ingestRunId: run.ingestRunId,
        ingestSegmentId: split.children[0].ingestSegmentId,
        page: page(1, 2, false, [
          detail("event-credit", "10.01", "CREDIT", "2026-08-14 00:01:00", "merchant-credit"),
          detail("event-debit", "2.50", "DEBIT", "2026-08-14 00:30:00"),
        ], 2),
        evidence: evidence('{"leaf":"left"}'),
        now: STARTED_AT + 2_000,
      });
      assert.equal(leftResult.kind, "accepted");
      assert.equal(leftResult.rootCompleted, false);
      assert.deepEqual(leftResult.normalized.map((result) => result.kind), ["created", "created"]);
      assert.equal(leftResult.run.status, "RUNNING");

      const right = requiredSegment(store.getNextPendingSegment(run.ingestRunId));
      assert.equal(right.ingestSegmentId, split.children[1].ingestSegmentId);
      const detailWithUnknownOrderField = detail(
        "event-credit-2",
        "3.00",
        "CREDIT",
        "2026-08-14 00:31:00",
      );
      const rightResult = store.recordSegmentPage({
        ingestRunId: run.ingestRunId,
        ingestSegmentId: right.ingestSegmentId,
        page: page(1, 2, false, [
          detail("event-debit", "2.50", "DEBIT", "2026-08-14 00:30:00"),
          {
            ...detailWithUnknownOrderField,
            raw: {
              ...(detailWithUnknownOrderField.raw as Record<string, unknown>),
              out_biz_no: "unknown-order-value",
            },
          },
        ], 2),
        evidence: evidence('{"leaf":"right"}'),
        now: STARTED_AT + 3_000,
      });

      assert.equal(rightResult.kind, "accepted");
      assert.equal(rightResult.rootCompleted, true);
      assert.deepEqual(rightResult.normalized.map((result) => result.kind), ["duplicate", "created"]);
      assert.equal(rightResult.run.status, "COMPLETED");
      assert.equal(rightResult.cursor.complete, true);
      assert.equal(rightResult.cursor.nextPageNo, null);
      assert.equal(rightResult.cursor.lastCompletedAt, STARTED_AT + 3_000);
      assert.equal(store.getNextPendingSegment(run.ingestRunId), null);
      assert.equal(store.getLedgerEntry("primary", "event-credit")?.merchantOrderNo, "merchant-credit");
      assert.equal(store.getLedgerEntry("primary", "event-credit-2")?.merchantOrderNo, null);
      assert.deepEqual(
        store.listLedgerEntries().map((entry) => [entry.externalEventId, entry.amountCents, entry.direction]),
        [
          ["event-credit-2", 300, "CREDIT"],
          ["event-debit", 250, "DEBIT"],
          ["event-credit", 1_001, "CREDIT"],
        ],
      );
      assert.deepEqual(databaseCounts(database), {
        pages: 3,
        events: 4,
        entries: 3,
        observations: 3,
        segments: 3,
      });
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("recursively splits by whole seconds and preserves a one-second shared boundary", async () => {
    await withLedgerStore(async ({ store }) => {
      const window = { start: "2026-08-14 00:00:00", end: "2026-08-14 00:00:04" };
      const run = store.startIngestRun({ ...window, pageSize: 1, now: STARTED_AT });
      let now = STARTED_AT;
      while (true) {
        const segment = store.getNextPendingSegment(run.ingestRunId);
        if (!segment) break;
        now += 1_000;
        if (spanMilliseconds(segment) > 1_000) {
          const result = store.recordSegmentPage({
            ingestRunId: run.ingestRunId,
            ingestSegmentId: segment.ingestSegmentId,
            page: page(1, 2, true, [
              detail(`probe-${segment.ingestSegmentId}`, "1.00", "CREDIT", segment.windowStart),
            ]),
            evidence: evidence(`{"probe":"${segment.ingestSegmentId}"}`),
            now,
          });
          assert.equal(result.kind, "split");
        } else {
          const result = store.recordSegmentPage({
            ingestRunId: run.ingestRunId,
            ingestSegmentId: segment.ingestSegmentId,
            page: page(1, 0, false, []),
            evidence: evidence(`{"leaf":"${segment.ingestSegmentId}"}`),
            now,
          });
          assert.equal(result.kind, "accepted");
        }
      }

      const segments = store.listIngestSegments(run.ingestRunId);
      assert.equal(segments.length, 7);
      assert.equal(segments.filter((segment) => segment.state === "SPLIT").length, 3);
      assert.deepEqual(
        segments
          .filter((segment) => segment.state === "COMPLETE")
          .map((segment) => [segment.windowStart, segment.windowEnd]),
        [
          ["2026-08-14 00:00:00", "2026-08-14 00:00:01"],
          ["2026-08-14 00:00:01", "2026-08-14 00:00:02"],
          ["2026-08-14 00:00:02", "2026-08-14 00:00:03"],
          ["2026-08-14 00:00:03", "2026-08-14 00:00:04"],
        ],
      );
      assert.equal(store.getRun(run.ingestRunId)?.status, "COMPLETED");
      assert.equal(store.getCursor()?.complete, true);
    });
  });

  it("resumes the same running segment tree after a page budget boundary", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const window = { start: "2026-08-14 00:00:00", end: "2026-08-14 00:00:04" };
      const run = store.startIngestRun({ ...window, pageSize: 1, now: STARTED_AT });
      const root = requiredSegment(store.getNextPendingSegment(run.ingestRunId));
      store.recordSegmentPage({
        ingestRunId: run.ingestRunId,
        ingestSegmentId: root.ingestSegmentId,
        page: page(1, 2, true, [detail("probe", "1.00", "CREDIT", window.start)]),
        evidence: evidence('{"probe":true}'),
        now: STARTED_AT + 1_000,
      });

      const resumed = store.startIngestRun({ ...window, pageSize: 1, now: STARTED_AT + 2_000 });
      assert.equal(resumed.ingestRunId, run.ingestRunId);
      const firstLeaf = requiredSegment(store.getNextPendingSegment(run.ingestRunId));
      store.recordSegmentPage({
        ingestRunId: run.ingestRunId,
        ingestSegmentId: firstLeaf.ingestSegmentId,
        page: page(1, 0, false, []),
        evidence: evidence('{"leaf":1}'),
        now: STARTED_AT + 3_000,
      });
      assert.equal(store.getRun(run.ingestRunId)?.status, "RUNNING");
      assert.equal(store.getCursor()?.nextPageNo, 1);

      const resumedAgain = store.startIngestRun({ ...window, pageSize: 1, now: STARTED_AT + 4_000 });
      assert.equal(resumedAgain.ingestRunId, run.ingestRunId);
      const secondLeaf = requiredSegment(store.getNextPendingSegment(run.ingestRunId));
      store.recordSegmentPage({
        ingestRunId: run.ingestRunId,
        ingestSegmentId: secondLeaf.ingestSegmentId,
        page: page(1, 0, false, []),
        evidence: evidence('{"leaf":2}'),
        now: STARTED_AT + 5_000,
      });

      assert.equal(store.getRun(run.ingestRunId)?.status, "COMPLETED");
      assert.deepEqual(
        database.read((connection) =>
          (connection.prepare("SELECT DISTINCT page_no FROM provider_raw_pages").all() as Array<{ page_no: bigint }>).map(
            (row) => Number(row.page_no),
          ),
        ),
        [1],
      );
    });
  });

  it("fails a one-second dense segment without advancing the root cursor", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const window = { start: "2026-08-14 00:00:00", end: "2026-08-14 00:00:01" };
      const run = store.startIngestRun({ ...window, pageSize: 1, now: STARTED_AT });
      const root = requiredSegment(store.getNextPendingSegment(run.ingestRunId));
      const result = store.recordSegmentPage({
        ingestRunId: run.ingestRunId,
        ingestSegmentId: root.ingestSegmentId,
        page: page(1, 2, true, [detail("dense", "1.00", "CREDIT", window.start)]),
        evidence: evidence('{"dense":true}'),
        now: STARTED_AT + 1_000,
      });

      assert.equal(result.kind, "density_exceeded");
      assert.equal(result.run.status, "FAILED");
      assert.equal(result.run.failureCode, "pagination_density_exceeded");
      assert.equal(result.segment.state, "PENDING");
      assert.equal(result.cursor.complete, false);
      assert.equal(result.cursor.nextPageNo, 1);
      assert.equal(result.cursor.windowEnd, window.end);
      assert.equal(store.listLedgerEntries().length, 0);
      assert.deepEqual(
        database.read((connection) => {
          const row = connection.prepare(
            "SELECT error_code, page_no FROM ingest_errors WHERE ingest_run_id = ?",
          ).get(run.ingestRunId) as { error_code: string; page_no: bigint };
          return { errorCode: row.error_code, pageNo: Number(row.page_no) };
        }),
        { errorCode: "pagination_density_exceeded", pageNo: 1 },
      );
      const retry = store.startIngestRun({ ...window, pageSize: 1, now: STARTED_AT + 2_000 });
      assert.notEqual(retry.ingestRunId, run.ingestRunId);
      assert.equal(store.getNextPendingSegment(retry.ingestRunId)?.state, "PENDING");
    });
  });

  it("rejects a changed oversized probe before splitting or advancing progress", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const baselineRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        baselineRun.ingestRunId,
        page(1, 1, false, [detail("probe-baseline", "1.00", "CREDIT", WINDOW.start)]),
        '{"probe":"baseline"}',
        STARTED_AT + 1_000,
      );

      const variantRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 2_000 });
      const root = requiredSegment(store.getNextPendingSegment(variantRun.ingestRunId));
      const rejected = store.recordSegmentPage({
        ingestRunId: variantRun.ingestRunId,
        ingestSegmentId: root.ingestSegmentId,
        page: page(1, 2, true, [
          detail("probe-new", "2.00", "CREDIT", "2026-08-14 00:20:00"),
        ]),
        evidence: evidence('{"probe":"changed","has_more":true}'),
        now: STARTED_AT + 3_000,
      });

      assert.equal(rejected.kind, "variant");
      assert.equal(rejected.run.status, "RUNNING");
      assert.equal(rejected.run.failureCode, null);
      assert.equal(rejected.run.pagesReceived, 0);
      assert.equal(rejected.run.detailsReceived, 0);
      assert.equal(rejected.segment.state, "PENDING");
      assert.deepEqual(rejected.children, []);
      assert.equal(store.listIngestSegments(variantRun.ingestRunId).length, 1);
      assert.equal(store.getLedgerEntry("primary", "probe-new"), null);
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT COUNT(*) AS count FROM provider_raw_events WHERE raw_page_id = ?",
        ).get(rejected.page.rawPageId) as { count: bigint }).count)),
        0,
      );
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("advances a completed sweep window once without losing its history or moving the normal lane", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const input = { ...WINDOW, pageSize: 1, now: STARTED_AT };
      store.startIngestRun(input);
      const normal = store.getCursor();
      const sweep = store.startIngestRun({ ...input, scanKind: "COMPENSATION_10M" });
      const items = page(1, 1, false, [detail("early", "1.10", "CREDIT", WINDOW.start)]);
      const { cursor } = recordOnlyLeaf(store, sweep.ingestRunId, items, '{"sweep":1}', STARTED_AT + 1000);
      assert.ok(cursor.complete && cursor.lastEventOccurredAt && cursor.lastCompletedAt);

      const next = {
        ...input,
        start: "2026-08-13 23:55:00",
        pageSize: 10,
        scanKind: "COMPENSATION_1H" as const,
        overlapMilliseconds: 60_000,
      };
      const resumed = store.startIngestRun(next);
      assert.equal(resumed.startedAt, cursor.lastCompletedAt);
      assert.deepEqual(store.startIngestRun(next), resumed);
      assert.deepEqual(store.getCursor("primary", "COMPENSATION"), {
        ...cursor,
        windowStart: next.start,
        pageSize: next.pageSize,
        scanKind: next.scanKind,
        overlapMilliseconds: next.overlapMilliseconds,
        complete: false,
        nextPageNo: 1,
        version: cursor.version + 1,
      });
      assert.deepEqual(store.getCursor(), normal);
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("keeps an ingest run scan kind immutable while it is running", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        scanKind: "COMPENSATION_1D",
        now: STARTED_AT,
      });

      assert.throws(
        () => database.write((connection) => {
          connection.prepare(
            "UPDATE ingest_runs SET scan_kind = 'NORMAL' WHERE ingest_run_id = ?",
          ).run(run.ingestRunId);
        }),
        /ingest run identity is immutable/,
      );
      assert.equal(store.getRun(run.ingestRunId)?.scanKind, "COMPENSATION_1D");
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("detects a compensation deadline moved beyond its allowed interval", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        run.ingestRunId,
        page(1, 0, false, []),
        '{"compensation":"baseline"}',
        STARTED_AT + 1_000,
      );
      assert.equal(database.integrityCheck().ok, true);

      database.write((connection) => {
        connection.prepare(
          `UPDATE ledger_compensation_state
              SET next_10m_at = updated_at + 60001
            WHERE provider_account_key = 'primary'`,
        ).run();
      });

      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.equal(integrity.domainViolations, 1);
      assert.equal(integrity.ok, false);
    });
  });

  it("does not accept a new credit when archive deduplication is unavailable", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      const items = page(1, 1, false, [detail("archived", "3.01", "CREDIT", "2026-08-14 00:01:00")]);
      const record = () => recordOnlyLeaf(store, run.ingestRunId, items, '{"rows":1}', STARTED_AT + 1_000);
      const before = databaseCounts(database);
      database.write(db => db.exec("ALTER TABLE archived_ledger_keys RENAME TO unavailable_keys"));
      assert.throws(record, /archived_ledger_keys/);
      assert.deepEqual(databaseCounts(database), before);
      database.write(db => db.exec("ALTER TABLE unavailable_keys RENAME TO archived_ledger_keys"));
      assert.equal(record().kind, "accepted");
    });
  });

  it("rolls back a whole page when a later insert is silently skipped and retries with fresh facts", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 2, now: STARTED_AT });
      const items = page(1, 2, false, [
        detail("first", "3.01", "CREDIT", "2026-08-14 00:01:00", "merchant-1"),
        detail("second", "4.02", "DEBIT", "2026-08-14 00:02:00"),
      ], 2);
      const record = () => recordOnlyLeaf(store, run.ingestRunId, items, '{"rows":2}', STARTED_AT + 1_000);
      const before = databaseCounts(database);
      database.write(db => db.exec(`
        CREATE TEMP TRIGGER skip_second BEFORE INSERT ON main.ledger_entries
        WHEN NEW.external_event_id = 'second' BEGIN SELECT RAISE(IGNORE); END;
      `));
      assert.throws(record, /ledger entry insert did not change exactly one row/);
      assert.deepEqual(databaseCounts(database), before);
      assert.equal(store.getCursor()?.complete, false);
      database.write(db => db.exec("DROP TRIGGER temp.skip_second"));

      assert.equal(record().kind, "accepted");
      assert.equal(store.getLedgerEntry("primary", "first")?.merchantOrderNo, "merchant-1");
      const second = store.getLedgerEntry("primary", "second");
      assert.equal(second?.merchantOrderNo, null);
      assert.equal(second?.amountCents, 402);
      assert.equal(second?.direction, "DEBIT");
      assert.equal(store.getCursor()?.complete, true);
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("rolls back an error and cursor yield when an existing cooldown silently skips its update", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const { ingestRunId } = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      const fail = () => store.recordIngestError({
        ingestRunId,
        errorKind: "transport",
        errorCode: "timeout",
        retryable: true,
        preserveRun: true,
        retrySchedule: { intervalMilliseconds: 5_000 },
        now: STARTED_AT + 1_000,
      });
      fail();
      const before = store.getCursor();
      database.write(db => db.exec(`
        CREATE TEMP TRIGGER skip_cooldown BEFORE UPDATE ON main.ledger_ingest_schedule_state
        BEGIN SELECT RAISE(IGNORE); END;
      `));
      assert.throws(fail, /ledger ingest schedule state was not persisted/);
      assert.deepEqual(store.getCursor(), before);
      assert.equal(database.read(db => db.prepare("SELECT 1 FROM ingest_errors").all().length), 1);
      database.write(db => db.exec("DROP TRIGGER temp.skip_cooldown"));
      assert.equal(fail().status, "RUNNING");
      assert.equal(store.getIngestScheduleState()?.consecutiveFailures, 2);
    });
  });

  it("rolls back the leaf, cursor, run, and compensation state when final completion aborts", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      const root = requiredSegment(store.getNextPendingSegment(run.ingestRunId));
      database.write((connection) => connection.exec(`
        CREATE TRIGGER test_abort_ingest_completion
        BEFORE INSERT ON ledger_compensation_state
        BEGIN
          SELECT RAISE(ABORT, 'injected final completion failure');
        END;
      `));
      assert.throws(
        () => store.recordSegmentPage({
          ingestRunId: run.ingestRunId,
          ingestSegmentId: root.ingestSegmentId,
          page: page(1, 1, false, [
            detail("atomic-event", "1.00", "CREDIT", "2026-08-14 00:01:00"),
          ]),
          evidence: evidence('{"atomic":true}'),
          now: STARTED_AT + 1_000,
        }),
        /injected final completion failure/,
      );
      database.write((connection) => connection.exec("DROP TRIGGER test_abort_ingest_completion"));

      assert.equal(store.getRun(run.ingestRunId)?.status, "RUNNING");
      assert.equal(store.getRootSegment(run.ingestRunId)?.state, "PENDING");
      assert.equal(store.getCursor()?.complete, false);
      assert.equal(store.getCompensationState(), null);
      assert.equal(store.listLedgerEntries().length, 0);
      assert.deepEqual(databaseCounts(database), {
        pages: 0,
        events: 0,
        entries: 0,
        observations: 0,
        segments: 1,
      });

      const retry = store.recordSegmentPage({
        ingestRunId: run.ingestRunId,
        ingestSegmentId: root.ingestSegmentId,
        page: page(1, 1, false, [
          detail("atomic-event", "1.00", "CREDIT", "2026-08-14 00:01:00"),
        ]),
        evidence: evidence('{"atomic":true}'),
        now: STARTED_AT + 2_000,
      });
      assert.equal(retry.kind, "accepted");
      assert.equal(retry.rootCompleted, true);
      assert.equal(retry.run.status, "COMPLETED");
      assert.ok(store.getCompensationState());
    });
  });

  it("rejects offset pages and inconsistent leaf metadata before persistence", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      const root = requiredSegment(store.getNextPendingSegment(run.ingestRunId));
      assert.throws(
        () => store.recordSegmentPage({
          ingestRunId: run.ingestRunId,
          ingestSegmentId: root.ingestSegmentId,
          page: page(2, 2, false, [detail("page-two", "1.00", "CREDIT", WINDOW.start)]),
          evidence: evidence('{"page":2}'),
          now: STARTED_AT + 1_000,
        }),
        /only accepts provider page one/,
      );
      assert.throws(
        () => store.recordSegmentPage({
          ingestRunId: run.ingestRunId,
          ingestSegmentId: root.ingestSegmentId,
          page: page(1, 2, false, [detail("incomplete", "1.00", "CREDIT", WINDOW.start)]),
          evidence: evidence('{"incomplete":true}'),
          now: STARTED_AT + 2_000,
        }),
        /must contain its complete result set/,
      );
      assert.throws(
        () => store.recordSegmentPage({
          ingestRunId: run.ingestRunId,
          ingestSegmentId: root.ingestSegmentId,
          page: page(1, 1, false, [
            detail("outside", "1.00", "CREDIT", "2026-08-14 01:00:01"),
          ]),
          evidence: evidence('{"outside":true}'),
          now: STARTED_AT + 3_000,
        }),
        /outside the ingest segment/,
      );
      assert.equal(databaseCounts(database).pages, 0);
      assert.equal(store.getCursor()?.nextPageNo, 1);
    });
  });

  it("rejects a changed leaf until the same signed response is observed twice", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const event = detail("overlap-event", "88.88", "CREDIT", "2026-08-14 00:10:00");
      const body = '{"event":"overlap-event","version":1}';
      const firstRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      const first = recordOnlyLeaf(
        store,
        firstRun.ingestRunId,
        page(1, 1, false, [event]),
        body,
        STARTED_AT + 1_000,
        evidence(body, "trace-1"),
      );
      assert.equal(first.observation, "inserted");

      const replayRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 2_000 });
      const replay = recordOnlyLeaf(
        store,
        replayRun.ingestRunId,
        page(1, 1, false, [event]),
        body,
        STARTED_AT + 3_000,
        evidence(body, "trace-2"),
      );
      assert.equal(replay.observation, "duplicate");
      assert.deepEqual(replay.normalized, []);
      assert.deepEqual(
        database.read((connection) => (connection.prepare(
          `SELECT trace_id, headers_json
             FROM ingest_run_page_observations
            ORDER BY observed_at`,
        ).all() as Array<{ trace_id: string; headers_json: string }>).map((row) => ({ ...row }))),
        [
          { trace_id: "trace-1", headers_json: '{"alipay-request-id":"trace-1"}' },
          { trace_id: "trace-2", headers_json: '{"alipay-request-id":"trace-2"}' },
        ],
      );

      const cursorBeforeVariant = store.getCursor();
      const variantEvent = detail(
        "variant-new-event",
        "99.99",
        "CREDIT",
        "2026-08-14 00:20:00",
      );
      const variantBody = '{"event":"variant-new-event","version":2}';
      const variantRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 4_000 });
      const variant = recordOnlyLeaf(
        store,
        variantRun.ingestRunId,
        page(1, 1, false, [variantEvent]),
        variantBody,
        STARTED_AT + 5_000,
      );
      assert.equal(variant.kind, "variant");
      assert.equal(variant.observation, "variant");
      assert.deepEqual(variant.normalized, []);
      assert.equal(variant.run.status, "RUNNING");
      assert.equal(variant.run.failureCode, null);
      assert.equal(variant.run.pagesReceived, 0);
      assert.equal(variant.run.detailsReceived, 0);
      assert.equal(variant.segment.state, "PENDING");
      assert.equal(variant.cursor.complete, false);
      assert.equal(variant.cursor.nextPageNo, 1);
      assert.equal(variant.cursor.lastEventOccurredAt, cursorBeforeVariant?.lastEventOccurredAt);
      assert.equal(store.getLedgerEntry("primary", "variant-new-event"), null);
      assert.equal(store.listOpenConflicts()[0]?.conflictType, "RAW_PAGE_VARIANT");
      assert.equal(variant.page.responseFingerprint, responseFingerprint(Buffer.from(variantBody, "utf8")));
      assert.deepEqual(
        database.read((connection) => (connection.prepare(
          `SELECT disposition
             FROM ingest_run_page_observations
            ORDER BY observation_sequence`,
        ).all() as Array<{ disposition: string }>).map((row) => row.disposition)),
        ["PROCESSED", "PROCESSED", "REJECTED_VARIANT"],
      );
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          `SELECT COUNT(*) AS count
             FROM ingest_errors
            WHERE ingest_run_id = ?
              AND error_code = 'pagination_variant'
              AND retryable = 1`,
        ).get(variantRun.ingestRunId) as { count: bigint }).count)),
        1,
      );
      assert.deepEqual(databaseCounts(database), {
        pages: 2,
        events: 1,
        entries: 1,
        observations: 3,
        segments: 3,
      });
      assert.equal(database.integrityCheck().ok, true);

      const confirmationRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 6_000,
      });
      const confirmed = recordOnlyLeaf(
        store,
        confirmationRun.ingestRunId,
        page(1, 1, false, [variantEvent]),
        variantBody,
        STARTED_AT + 7_000,
      );
      assert.equal(confirmed.kind, "accepted");
      assert.equal(confirmed.observation, "confirmed_variant");
      assert.equal(confirmed.normalized[0]?.kind, "created");
      assert.equal(confirmed.run.status, "COMPLETED");
      assert.equal(store.getLedgerEntry("primary", "variant-new-event")?.amountCents, 9_999);
      const resolvedVariant = store.conflictPage("primary", "RESOLVED").conflicts.find(
        (conflict) => conflict.conflictType === "RAW_PAGE_VARIANT",
      );
      assert.ok(resolvedVariant);
      assert.equal(resolvedVariant.resolutionAction, "CONFIRM_VARIANT");
      assert.equal(resolvedVariant.resolvedAt, STARTED_AT + 7_000);
      assert.equal(
        store.listOpenConflicts().some((conflict) => conflict.conflictType === "RAW_PAGE_VARIANT"),
        false,
      );
      const resolvedDetail = store.conflict(resolvedVariant.conflictId);
      assert.equal(resolvedDetail?.resolutionOperation?.actorType, "SYSTEM");
      assert.equal(resolvedDetail?.resolutionOperation?.action, "CONFIRM_VARIANT");
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          `SELECT COUNT(*) AS count
             FROM audit_events
            WHERE action = 'ledger.conflict_variant_confirmed'
              AND subject_id = ?`,
        ).get(resolvedVariant.conflictId) as { count: bigint }).count)),
        1,
      );
      assert.deepEqual(databaseCounts(database), {
        pages: 2,
        events: 2,
        entries: 2,
        observations: 4,
        segments: 3,
      });
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("requires consecutive equality instead of trusting an older matching response", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const eventA = detail("sequence-A", "1.00", "CREDIT", "2026-08-14 00:10:00");
      const eventB = detail("sequence-B", "2.00", "CREDIT", "2026-08-14 00:20:00");
      const eventC = detail("sequence-C", "3.00", "CREDIT", "2026-08-14 00:30:00");
      const scan = (
        event: AccountLogDetail,
        body: string,
        offset: number,
      ) => {
        const run = store.startIngestRun({
          ...WINDOW,
          pageSize: 1,
          now: STARTED_AT + offset,
        });
        return recordOnlyLeaf(
          store,
          run.ingestRunId,
          page(1, 1, false, [event]),
          body,
          STARTED_AT + offset + 1_000,
        );
      };

      assert.equal(scan(eventA, '{"sequence":"A"}', 0).kind, "accepted");
      assert.equal(scan(eventB, '{"sequence":"B"}', 2_000).kind, "variant");

      const historicalA = scan(eventA, '{"sequence":"A"}', 4_000);
      assert.equal(historicalA.kind, "variant");
      assert.equal(historicalA.run.status, "RUNNING");
      assert.equal(historicalA.cursor.complete, false);

      const confirmedA = scan(eventA, '{"sequence":"A"}', 6_000);
      assert.equal(confirmedA.kind, "accepted");
      assert.equal(confirmedA.observation, "confirmed_variant");
      assert.deepEqual(confirmedA.normalized, []);

      assert.equal(scan(eventB, '{"sequence":"B"}', 8_000).kind, "variant");
      assert.equal(scan(eventC, '{"sequence":"C"}', 10_000).kind, "variant");
      const nonConsecutiveB = scan(eventB, '{"sequence":"B"}', 12_000);
      assert.equal(nonConsecutiveB.kind, "variant");
      assert.equal(store.getLedgerEntry("primary", "sequence-B"), null);
      assert.equal(store.getLedgerEntry("primary", "sequence-C"), null);

      const confirmedB = scan(eventB, '{"sequence":"B"}', 14_000);
      assert.equal(confirmedB.kind, "accepted");
      assert.equal(confirmedB.observation, "confirmed_variant");
      assert.equal(confirmedB.normalized[0]?.kind, "created");
      assert.equal(store.getLedgerEntry("primary", "sequence-B")?.amountCents, 200);
      assert.equal(store.getLedgerEntry("primary", "sequence-C"), null);
      assert.deepEqual(
        database.read((connection) => (connection.prepare(
          `SELECT observation_sequence
             FROM ingest_run_page_observations
            ORDER BY observation_sequence`,
        ).all() as Array<{ observation_sequence: bigint }>).map((row) =>
          Number(row.observation_sequence))),
        [1, 2, 3, 4, 5, 6, 7, 8],
      );
      const variantConflicts = store.conflictPage("primary", "ALL", null, 100).conflicts
        .filter((conflict) => conflict.conflictType === "RAW_PAGE_VARIANT");
      assert.deepEqual(
        variantConflicts
          .filter((conflict) => conflict.status === "RESOLVED")
          .map((conflict) => conflict.details.previous_observation_sequence)
          .sort(),
        [2, 6],
      );
      assert.deepEqual(
        variantConflicts
          .filter((conflict) => conflict.status === "OPEN")
          .map((conflict) => conflict.details.previous_observation_sequence)
          .sort(),
        [1, 4, 5],
      );
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          `SELECT COUNT(*) AS count
             FROM audit_events
            WHERE action = 'ledger.conflict_variant_confirmed'`,
        ).get() as { count: bigint }).count)),
        2,
      );
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("enforces response transitions and raw-event admission below the store", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const baselineRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        baselineRun.ingestRunId,
        page(1, 0, false, []),
        '{"transition":"A"}',
        STARTED_AT + 1_000,
      );

      const changedRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 2_000,
      });
      const changedSegment = requiredSegment(store.getNextPendingSegment(changedRun.ingestRunId));
      assert.throws(
        () => database.write((connection) => {
          const rawPageId = "10000000-0000-4000-8000-000000000001";
          insertSyntheticRawPage(connection, {
            rawPageId,
            ingestRunId: changedRun.ingestRunId,
            windowStart: changedSegment.windowStart,
            windowEnd: changedSegment.windowEnd,
            body: '{"transition":"B"}',
            now: STARTED_AT + 3_000,
          });
          insertSyntheticObservation(connection, {
            ingestRunId: changedRun.ingestRunId,
            ingestSegmentId: changedSegment.ingestSegmentId,
            rawPageId,
            disposition: "PROCESSED",
            sequence: 2,
            now: STARTED_AT + 3_000,
          });
        }),
        /observation transition is invalid/,
      );

      const rejected = store.recordSegmentPage({
        ingestRunId: changedRun.ingestRunId,
        ingestSegmentId: changedSegment.ingestSegmentId,
        page: page(1, 0, false, []),
        evidence: evidence('{"transition":"B"}'),
        now: STARTED_AT + 4_000,
      });
      assert.equal(rejected.kind, "variant");

      const rawPayload = Buffer.from('{"injected":true}', "utf8");
      assert.throws(
        () => database.write((connection) => connection.prepare(
          `INSERT INTO provider_raw_events(
             raw_event_id, raw_page_id, provider_account_key, ordinal,
             external_event_id, occurred_at_text, amount_text, direction_text,
             alipay_order_no, merchant_order_no, trans_memo, other_account,
             payload_fingerprint, observed_at
           ) VALUES (?, ?, 'primary', 0, NULL, NULL, NULL, NULL,
                     NULL, NULL, NULL, NULL, ?, ?)`,
        ).run(
          "20000000-0000-4000-8000-000000000001",
          rejected.page.rawPageId,
          payloadFingerprint(rawPayload),
          STARTED_AT + 5_000,
        )),
        /raw events require a processed accepted leaf/,
      );

      const confirmationRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 6_000,
      });
      const confirmationSegment = requiredSegment(
        store.getNextPendingSegment(confirmationRun.ingestRunId),
      );
      assert.throws(
        () => database.write((connection) => insertSyntheticObservation(connection, {
          ingestRunId: confirmationRun.ingestRunId,
          ingestSegmentId: confirmationSegment.ingestSegmentId,
          rawPageId: rejected.page.rawPageId,
          disposition: "REJECTED_VARIANT",
          sequence: 3,
          now: STARTED_AT + 7_000,
        })),
        /observation transition is invalid/,
      );

      const confirmed = store.recordSegmentPage({
        ingestRunId: confirmationRun.ingestRunId,
        ingestSegmentId: confirmationSegment.ingestSegmentId,
        page: page(1, 0, false, []),
        evidence: evidence('{"transition":"B"}'),
        now: STARTED_AT + 8_000,
      });
      assert.equal(confirmed.kind, "accepted");
      assert.equal(confirmed.observation, "confirmed_variant");
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("detects a processed response that bypassed the consecutive transition", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const baselineRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        baselineRun.ingestRunId,
        page(1, 0, false, []),
        '{"integrity-transition":"A"}',
        STARTED_AT + 1_000,
      );
      const rejectedRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 2_000,
      });
      const rejected = recordOnlyLeaf(
        store,
        rejectedRun.ingestRunId,
        page(1, 0, false, []),
        '{"integrity-transition":"B"}',
        STARTED_AT + 3_000,
      );
      assert.equal(rejected.kind, "variant");

      const corruptRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 4_000,
      });
      const corruptSegment = requiredSegment(store.getNextPendingSegment(corruptRun.ingestRunId));
      const transitionTrigger = database.read((connection) => connection.prepare(
        `SELECT sql FROM sqlite_schema
          WHERE type = 'trigger'
            AND name = 'ingest_run_page_observations_transition_valid_insert'`,
      ).get() as { sql: string });

      database.write((connection) => {
        connection.exec("DROP TRIGGER ingest_run_page_observations_transition_valid_insert");
        const rawPageId = "30000000-0000-4000-8000-000000000001";
        insertSyntheticRawPage(connection, {
          rawPageId,
          ingestRunId: corruptRun.ingestRunId,
          windowStart: corruptSegment.windowStart,
          windowEnd: corruptSegment.windowEnd,
          body: '{"integrity-transition":"C"}',
          now: STARTED_AT + 5_000,
        });
        insertSyntheticObservation(connection, {
          ingestRunId: corruptRun.ingestRunId,
          ingestSegmentId: corruptSegment.ingestSegmentId,
          rawPageId,
          disposition: "PROCESSED",
          sequence: 3,
          now: STARTED_AT + 5_000,
        });
        connection.prepare(
          "UPDATE ingest_runs SET pages_received = 1 WHERE ingest_run_id = ?",
        ).run(corruptRun.ingestRunId);
        connection.prepare(
          `UPDATE ingest_runs
              SET status = 'FAILED', completed_at = ?, failure_code = 'injected_failure'
            WHERE ingest_run_id = ?`,
        ).run(STARTED_AT + 5_000, corruptRun.ingestRunId);
        connection.exec(transitionTrigger.sql);
      });

      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.ok(integrity.domainViolations >= 1);
      assert.equal(integrity.ok, false);
    });
  });

  it("allows monotonic gaps in observation sequence left by previously pruned legacy databases", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        run.ingestRunId,
        page(1, 0, false, []),
        '{"integrity-sequence":"A"}',
        STARTED_AT + 1_000,
      );
      const immutableTrigger = database.read((connection) => connection.prepare(
        `SELECT sql FROM sqlite_schema
          WHERE type = 'trigger'
            AND name = 'ingest_run_page_observations_no_update'`,
      ).get() as { sql: string });
      database.write((connection) => {
        connection.exec("DROP TRIGGER ingest_run_page_observations_no_update");
        connection.exec(
          "UPDATE ingest_run_page_observations SET observation_sequence = 2",
        );
        connection.exec(immutableTrigger.sql);
      });

      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.equal(integrity.domainViolations, 0);
      assert.equal(integrity.ok, true);
    });
  });

  it("detects a gap in per-page observation attempts", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        run.ingestRunId,
        page(1, 0, false, []),
        '{"attempt":"A"}',
        STARTED_AT + 1_000,
      );
      const triggers = database.read((connection) => connection.prepare(
        `SELECT name, sql FROM sqlite_schema
          WHERE type = 'trigger'
            AND name IN (
              'ingest_run_page_observations_no_update',
              'ingest_run_page_observations_sequence_valid_insert'
            )`,
      ).all() as Array<{ name: string; sql: string }>);
      database.write((connection) => {
        connection.exec("DROP TRIGGER ingest_run_page_observations_no_update");
        connection.prepare(
          "UPDATE ingest_run_page_observations SET observation_attempt = 2",
        ).run();
        for (const trigger of triggers) {
          if (trigger.name === "ingest_run_page_observations_no_update") {
            connection.exec(trigger.sql);
          }
        }
      });
      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.ok(integrity.domainViolations >= 1);
      assert.equal(integrity.ok, false);
    });
  });

  it("detects rejected variant evidence with its retryable error removed", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const baselineRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        baselineRun.ingestRunId,
        page(1, 0, false, []),
        '{"integrity-evidence":"A"}',
        STARTED_AT + 1_000,
      );
      const variantRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 2_000,
      });
      const variant = recordOnlyLeaf(
        store,
        variantRun.ingestRunId,
        page(1, 0, false, []),
        '{"integrity-evidence":"B"}',
        STARTED_AT + 3_000,
      );
      assert.equal(variant.kind, "variant");
      const noDeleteTrigger = database.read((connection) => connection.prepare(
        `SELECT sql FROM sqlite_schema
          WHERE type = 'trigger'
            AND name = 'ingest_errors_no_delete'`,
      ).get() as { sql: string });
      database.write((connection) => {
        connection.exec("DROP TRIGGER ingest_errors_no_delete");
        connection.prepare("DELETE FROM ingest_errors WHERE ingest_run_id = ?")
          .run(variantRun.ingestRunId);
        connection.exec(noDeleteTrigger.sql);
      });

      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.ok(integrity.domainViolations >= 1);
      assert.equal(integrity.ok, false);
    });
  });

  it("detects forged rejected-variant conflict evidence and its fingerprint", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const baselineRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        baselineRun.ingestRunId,
        page(1, 0, false, []),
        '{"integrity-conflict":"A"}',
        STARTED_AT + 1_000,
      );
      const variantRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 2_000,
      });
      const variant = recordOnlyLeaf(
        store,
        variantRun.ingestRunId,
        page(1, 0, false, []),
        '{"integrity-conflict":"B"}',
        STARTED_AT + 3_000,
      );
      assert.equal(variant.kind, "variant");

      const immutableTrigger = database.read((connection) => connection.prepare(
        `SELECT sql FROM sqlite_schema
          WHERE type = 'trigger' AND name = 'ledger_conflicts_evidence_immutable'`,
      ).get() as { sql: string });
      database.write((connection) => {
        connection.exec("DROP TRIGGER ledger_conflicts_evidence_immutable");
        connection.prepare(
          `UPDATE ledger_conflicts
              SET details_json = json_set(
                    details_json,
                    '$.existing_raw_page_id',
                    '00000000-0000-4000-8000-000000000001'
                  ),
                  conflict_fingerprint =
                    CASE substr(conflict_fingerprint, 1, 1)
                      WHEN '0' THEN '1' || substr(conflict_fingerprint, 2)
                      ELSE '0' || substr(conflict_fingerprint, 2)
                    END
            WHERE conflict_type = 'RAW_PAGE_VARIANT'`,
        ).run();
        connection.exec(immutableTrigger.sql);
      });

      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.ok(integrity.domainViolations >= 2);
      assert.equal(integrity.ok, false);
    });
  });

  it("accepts four-field legacy page variants but rejects duplicate evidence keys", async () => {
    await withLedgerStore(async ({ database, store }) => {
      for (const [index, body] of ['{"v":1}', '{"v":2}', '{"v":2}'].entries()) {
        const now = STARTED_AT + index * 2_000;
        const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now });
        recordOnlyLeaf(store, run.ingestRunId, page(1, 0, false, []), body, now + 1_000);
      }
      const [variant] = store.conflictPage("primary", "ALL", null, 1).conflicts;
      assert.ok(variant);
      const fingerprint = conflictFingerprint([
        "RAW_PAGE_VARIANT", variant.details.request_fingerprint,
        variant.existingSemanticFingerprint, variant.incomingSemanticFingerprint,
      ]);
      // Older databases retained only the processed observation and had no sequence in the evidence.
      database.write((connection) => {
        const triggers = connection.prepare(`SELECT name, sql FROM sqlite_schema WHERE name IN (
          'ingest_run_page_observations_no_delete', 'ingest_run_page_observations_no_update',
          'ledger_conflicts_evidence_immutable'
        )`).all();
        for (const trigger of triggers) connection.exec(`DROP TRIGGER ${trigger.name}`);
        connection.exec(`DELETE FROM ingest_run_page_observations WHERE disposition = 'REJECTED_VARIANT';
          UPDATE ingest_run_page_observations SET transition_enforced = 0, observation_attempt = 1`);
        connection.prepare(`UPDATE ledger_conflicts
          SET details_json = json_remove(details_json, '$.previous_observation_sequence'),
              conflict_fingerprint = ?`).run(fingerprint);
        for (const trigger of triggers) connection.exec(String(trigger.sql));
      });
      assert.equal(database.integrityCheck().ok, true);
      database.write((connection) => {
        const trigger = connection.prepare(
          "SELECT sql FROM sqlite_schema WHERE name = 'ledger_conflicts_evidence_immutable'",
        ).get();
        assert.ok(trigger);
        connection.exec("DROP TRIGGER ledger_conflicts_evidence_immutable");
        connection.exec(`UPDATE ledger_conflicts SET details_json =
          '{"request_fingerprint":' || json_quote(json_extract(details_json, '$.request_fingerprint'))
          || ',' || substr(details_json, 2)`);
        connection.exec(String(trigger.sql));
      });
      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.domainViolations, 1);
      assert.equal(integrity.ok, false);
    });
  });

  it("detects a self-consistent variant conflict detached from its observation", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const baselineRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        baselineRun.ingestRunId,
        page(1, 0, false, []),
        '{"integrity-orphan":"A"}',
        STARTED_AT + 1_000,
      );
      const variantRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 2_000,
      });
      const variant = recordOnlyLeaf(
        store,
        variantRun.ingestRunId,
        page(1, 0, false, []),
        '{"integrity-orphan":"B"}',
        STARTED_AT + 3_000,
      );
      assert.equal(variant.kind, "variant");

      const evidence = database.read((connection) => connection.prepare(
        `SELECT details_json, existing_semantic_fingerprint,
                incoming_semantic_fingerprint
           FROM ledger_conflicts
          WHERE conflict_type = 'RAW_PAGE_VARIANT'`,
      ).get() as {
        details_json: string;
        existing_semantic_fingerprint: string;
        incoming_semantic_fingerprint: string;
      });
      const details = JSON.parse(evidence.details_json) as {
        request_fingerprint: string;
        ingest_segment_id: string;
        previous_observation_sequence: number;
        existing_raw_page_id: string;
        incoming_raw_page_id: string;
      };
      const detachedSegmentId = "00000000-0000-4000-8000-000000000001";
      const detachedDetails = {
        ...details,
        ingest_segment_id: detachedSegmentId,
      };
      const detachedFingerprint = pageVariantConflictFingerprint({
        requestFingerprint: details.request_fingerprint,
        ingestSegmentId: detachedSegmentId,
        previousObservationSequence: details.previous_observation_sequence,
        existingRawPageId: details.existing_raw_page_id,
        existingResponseFingerprint: evidence.existing_semantic_fingerprint,
        incomingRawPageId: details.incoming_raw_page_id,
        incomingResponseFingerprint: evidence.incoming_semantic_fingerprint,
      });
      const immutableTrigger = database.read((connection) => connection.prepare(
        `SELECT sql FROM sqlite_schema
          WHERE type = 'trigger' AND name = 'ledger_conflicts_evidence_immutable'`,
      ).get() as { sql: string });
      database.write((connection) => {
        connection.exec("DROP TRIGGER ledger_conflicts_evidence_immutable");
        connection.prepare(
          `UPDATE ledger_conflicts
              SET details_json = ?, conflict_fingerprint = ?
            WHERE conflict_type = 'RAW_PAGE_VARIANT'`,
        ).run(JSON.stringify(detachedDetails), detachedFingerprint);
        connection.exec(immutableTrigger.sql);
      });

      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.ok(integrity.domainViolations >= 1);
      assert.equal(integrity.ok, false);
    });
  });

  it("rolls back every variant artifact when the terminal failure transition aborts", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const baselineRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      recordOnlyLeaf(
        store,
        baselineRun.ingestRunId,
        page(1, 1, false, [
          detail("variant-atomic-A", "1.00", "CREDIT", "2026-08-14 00:10:00"),
        ]),
        '{"atomic":"A"}',
        STARTED_AT + 1_000,
      );

      const variantRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 2_000 });
      const root = requiredSegment(store.getNextPendingSegment(variantRun.ingestRunId));
      const cursorVersion = store.getCursor()?.version;
      database.write((connection) => connection.exec(`
        CREATE TRIGGER test_abort_pagination_variant_failure
        BEFORE INSERT ON ledger_ingest_schedule_state
        BEGIN
          SELECT RAISE(ABORT, 'injected pagination variant failure');
        END;
      `));
      assert.throws(
        () => store.recordSegmentPage({
          ingestRunId: variantRun.ingestRunId,
          ingestSegmentId: root.ingestSegmentId,
          page: page(1, 1, false, [
            detail("variant-atomic-B", "2.00", "CREDIT", "2026-08-14 00:20:00"),
          ]),
          evidence: evidence('{"atomic":"B"}'),
          now: STARTED_AT + 3_000,
        }),
        /injected pagination variant failure/,
      );
      database.write((connection) => connection.exec(
        "DROP TRIGGER test_abort_pagination_variant_failure",
      ));

      assert.equal(store.getRun(variantRun.ingestRunId)?.status, "RUNNING");
      assert.equal(store.getRootSegment(variantRun.ingestRunId)?.state, "PENDING");
      assert.equal(store.getCursor()?.version, cursorVersion);
      assert.equal(store.listOpenConflicts().length, 0);
      assert.deepEqual(databaseCounts(database), {
        pages: 1,
        events: 1,
        entries: 1,
        observations: 1,
        segments: 2,
      });
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT COUNT(*) AS count FROM ingest_errors",
        ).get() as { count: bigint }).count)),
        0,
      );

      const retry = store.recordSegmentPage({
        ingestRunId: variantRun.ingestRunId,
        ingestSegmentId: root.ingestSegmentId,
        page: page(1, 1, false, [
          detail("variant-atomic-B", "2.00", "CREDIT", "2026-08-14 00:20:00"),
        ]),
        evidence: evidence('{"atomic":"B"}'),
        now: STARTED_AT + 4_000,
      });
      assert.equal(retry.kind, "variant");
      assert.equal(retry.run.status, "RUNNING");
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("isolates changed semantics and malformed leaf events", async () => {
    await withLedgerStore(async ({ store }) => {
      const firstRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      store.recordPage({
        ingestRunId: firstRun.ingestRunId,
        page: page(1, 1, false, [detail("same-id", "10.00", "CREDIT", "2026-08-14 00:01:00")]),
        evidence: evidence('{"amount":"10.00"}'),
        now: STARTED_AT + 1_000,
      });
      const secondRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 2_000 });
      const rejected = store.recordPage({
        ingestRunId: secondRun.ingestRunId,
        page: page(1, 1, false, [detail("same-id", "11.00", "CREDIT", "2026-08-14 00:01:00")]),
        evidence: evidence('{"amount":"11.00"}'),
        now: STARTED_AT + 3_000,
      });
      assert.equal(rejected.kind, "variant");
      assert.deepEqual(rejected.normalized, []);

      const confirmationRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 4_000,
      });
      const conflicting = store.recordPage({
        ingestRunId: confirmationRun.ingestRunId,
        page: page(1, 1, false, [detail("same-id", "11.00", "CREDIT", "2026-08-14 00:01:00")]),
        evidence: evidence('{"amount":"11.00"}'),
        now: STARTED_AT + 5_000,
      });
      assert.equal(conflicting.kind, "confirmed_variant");
      assert.equal(conflicting.normalized[0]?.kind, "conflict");
      assert.equal(store.getLedgerEntry("primary", "same-id")?.amountCents, 1_000);
      assert.equal(store.getLedgerEntry("primary", "same-id")?.state, "UNALLOCATED");

      const malformedRun = store.startIngestRun({ ...WINDOW, pageSize: 2, now: STARTED_AT + 6_000 });
      const malformed = store.recordPage({
        ingestRunId: malformedRun.ingestRunId,
        page: page(1, 2, false, [
          detail(null, "1.00", "CREDIT", "2026-08-14 00:01:00"),
          detail("bad-amount", "1.001", "CREDIT", "2026-08-14 00:02:00"),
        ], 2),
        evidence: evidence('{"malformed":true}'),
        now: STARTED_AT + 7_000,
      });
      assert.deepEqual(malformed.normalized.map((item) => item.kind), ["isolated", "isolated"]);
      assert.equal(store.listOpenConflicts().some((item) => item.conflictType === "MISSING_EXTERNAL_ID"), true);
      assert.equal(store.listOpenConflicts().some((item) => item.conflictType === "INVALID_AMOUNT"), true);

      // Empty or whitespace-only optional Alipay fields must normalize to null instead of isolating valid credits.
      const emptyOptionalRun = store.startIngestRun({ ...WINDOW, pageSize: 3, now: STARTED_AT + 8_000 });
      const emptyOptional = store.recordPage({
        ingestRunId: emptyOptionalRun.ingestRunId,
        page: page(1, 1, false, [
          {
            ...detail("empty-optional-fields", "9.90", "CREDIT", "2026-08-14 00:03:00"),
            alipayOrderNo: "",
            merchantOrderNo: "   ",
            transMemo: "",
            otherAccount: " \t ",
          },
        ], 3),
        evidence: evidence('{"emptyOptional":true}'),
        now: STARTED_AT + 9_000,
      });
      assert.equal(emptyOptional.normalized[0]?.kind, "created");
      const persisted = store.getLedgerEntry("primary", "empty-optional-fields");
      assert.ok(persisted);
      assert.equal(persisted.amountCents, 990);
      assert.equal(persisted.transMemo, null);
      assert.equal(persisted.merchantOrderNo, null);
      assert.equal(persisted.alipayOrderNo, null);
      assert.equal(persisted.otherAccount, null);
      assert.equal(store.listOpenConflicts().some((item) => item.conflictType === "INVALID_SHAPE"), false);
    });
  });

  it("provides stable conflict pagination, structured detail, and complete summary counts", async () => {
    await withLedgerStore(async ({ store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 3, now: STARTED_AT });
      const isolated = store.recordPage({
        ingestRunId: run.ingestRunId,
        page: page(1, 3, false, [
          detail("invalid-amount-page", "1.001", "CREDIT", "2026-08-14 00:01:00"),
          detail(null, "2.00", "CREDIT", "2026-08-14 00:02:00"),
          detail("invalid-direction-page", "3.00", "SIDEWAYS", "2026-08-14 00:03:00"),
        ], 3),
        evidence: evidence('{"conflicts":"page"}'),
        now: STARTED_AT + 1_000,
      });
      assert.deepEqual(isolated.normalized.map((item) => item.kind), ["isolated", "isolated", "isolated"]);

      const expected = store.listOpenConflicts("primary", 100);
      assert.equal(expected.length, 3);
      assert.equal(new Set(expected.map((conflict) => conflict.createdAt)).size, 1);
      const paged: string[] = [];
      let cursor = null;
      do {
        const result = store.conflictPage("primary", "OPEN", cursor, 1);
        paged.push(...result.conflicts.map((conflict) => conflict.conflictId));
        cursor = result.nextCursor;
      } while (cursor !== null);
      assert.deepEqual(paged, expected.map((conflict) => conflict.conflictId));

      const amountConflict = expected.find((conflict) => conflict.conflictType === "INVALID_AMOUNT");
      assert.ok(amountConflict);
      const conflictDetail = store.conflict(amountConflict.conflictId);
      assert.equal(conflictDetail?.incomingEvent?.amountText, "1.001");
      assert.equal(conflictDetail?.incomingEvent?.externalEventId, "invalid-amount-page");
      assert.equal(conflictDetail?.rawPage?.httpStatus, 200);
      assert.equal(conflictDetail?.existingLedgerEntry, null);
      assert.equal(conflictDetail?.resolutionOperation, null);
      assert.equal(Object.hasOwn(conflictDetail?.rawPage ?? {}, "body"), false);
      assert.equal(Object.hasOwn(conflictDetail?.incomingEvent ?? {}, "rawPayload"), false);

      const summary = store.conflictSummary();
      assert.deepEqual(
        { open: summary.open, resolved: summary.resolved, ignored: summary.ignored, total: summary.total },
        { open: 3, resolved: 0, ignored: 0, total: 3 },
      );
      assert.equal(
        summary.byType.find((item) => item.conflictType === "INVALID_AMOUNT")?.open,
        1,
      );
      assert.equal(
        summary.byType.find((item) => item.conflictType === "MISSING_EXTERNAL_ID")?.open,
        1,
      );
      assert.equal(
        summary.byType.find((item) => item.conflictType === "INVALID_DIRECTION")?.open,
        1,
      );
      assert.equal(store.conflict(randomUUID()), null);
    });
  });

  it("resolves isolated evidence once with exact replay and immutable operation history", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 2, now: STARTED_AT });
      store.recordPage({
        ingestRunId: run.ingestRunId,
        page: page(1, 2, false, [
          detail("isolated-resolution-a", "1.001", "CREDIT", "2026-08-14 00:01:00"),
          detail("isolated-resolution-b", "2.001", "CREDIT", "2026-08-14 00:02:00"),
        ], 2),
        evidence: evidence('{"conflicts":"resolution"}'),
        now: STARTED_AT + 1_000,
      });
      const [first, second] = store.listOpenConflicts().filter(
        (conflict) => conflict.conflictType === "INVALID_AMOUNT",
      );
      assert.ok(first);
      assert.ok(second);

      assert.throws(
        () => store.resolveConflict({
          conflictOperationId: randomUUID(),
          conflictId: first.conflictId,
          action: "KEEP_EXISTING",
          actorId: "admin",
          reason: "wrong action",
          now: STARTED_AT + 2_000,
        }),
        (error: unknown) =>
          error instanceof LedgerConflictError && error.code === "ledger_conflict_action_not_allowed",
      );

      const conflictOperationId = randomUUID();
      const input = {
        conflictOperationId,
        conflictId: first.conflictId,
        action: "ACKNOWLEDGE_ISOLATED" as const,
        actorId: "admin",
        reason: "provider evidence is malformed and intentionally isolated",
        requestId: "request-ledger-conflict-1",
        remoteAddressHash: "a".repeat(64),
        now: STARTED_AT + 2_000,
      };
      const resolved = store.resolveConflict(input);
      assert.equal(resolved.replayed, false);
      assert.equal(resolved.operation.action, "ACKNOWLEDGE_ISOLATED");
      assert.equal(resolved.conflict.status, "IGNORED");
      assert.equal(resolved.conflict.resolutionAction, "ACKNOWLEDGE_ISOLATED");
      assert.equal(resolved.conflict.resolutionOperationId, conflictOperationId);
      assert.equal(store.getLedgerEntry("primary", "isolated-resolution-a"), null);

      const replay = store.resolveConflict({
        ...input,
        requestId: "different-transport-request",
        remoteAddressHash: "b".repeat(64),
        now: STARTED_AT + 9_000,
      });
      assert.equal(replay.replayed, true);
      assert.deepEqual(replay.operation, resolved.operation);
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          `SELECT COUNT(*) AS count FROM audit_events
            WHERE action = 'ledger.conflict_isolation_acknowledged'
              AND subject_id = ?`,
        ).get(first.conflictId) as { count: bigint }).count)),
        1,
      );

      assert.throws(
        () => store.resolveConflict({ ...input, reason: "different reason" }),
        (error: unknown) =>
          error instanceof LedgerConflictError && error.code === "ledger_conflict_operation_conflict",
      );
      assert.throws(
        () => store.resolveConflict({
          ...input,
          conflictOperationId: randomUUID(),
        }),
        (error: unknown) =>
          error instanceof LedgerConflictError && error.code === "ledger_conflict_state_conflict",
      );
      assert.throws(
        () => store.resolveConflict({
          ...input,
          conflictId: second.conflictId,
        }),
        (error: unknown) =>
          error instanceof LedgerConflictError && error.code === "ledger_conflict_operation_conflict",
      );

      assert.throws(
        () => database.write((connection) => connection.prepare(
          "UPDATE ledger_conflict_operations SET reason = 'rewritten' WHERE conflict_operation_id = ?",
        ).run(conflictOperationId)),
        /immutable/,
      );
      assert.throws(
        () => database.write((connection) => connection.prepare(
          "DELETE FROM ledger_conflict_operations WHERE conflict_operation_id = ?",
        ).run(conflictOperationId)),
        /cannot be deleted/,
      );
      assert.throws(
        () => database.write((connection) => connection.prepare(
          `UPDATE ledger_conflicts
              SET status = 'OPEN', resolution_json = NULL, resolved_at = NULL,
                  resolution_operation_id = NULL, resolution_fingerprint = NULL
            WHERE conflict_id = ?`,
        ).run(first.conflictId)),
        /transition is invalid/,
      );
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("rolls conflict operations back when state transition or audit append fails", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 2, now: STARTED_AT });
      store.recordPage({
        ingestRunId: run.ingestRunId,
        page: page(1, 2, false, [
          detail("rollback-state", "1.001", "CREDIT", "2026-08-14 00:01:00"),
          detail("rollback-audit", "2.001", "CREDIT", "2026-08-14 00:02:00"),
        ], 2),
        evidence: evidence('{"conflicts":"rollback"}'),
        now: STARTED_AT + 1_000,
      });
      const [stateConflict, auditConflict] = store.listOpenConflicts().filter(
        (conflict) => conflict.conflictType === "INVALID_AMOUNT",
      );
      assert.ok(stateConflict);
      assert.ok(auditConflict);

      const stateOperationId = randomUUID();
      database.write((connection) => connection.exec(`
        CREATE TRIGGER test_block_ledger_conflict_resolution
        BEFORE UPDATE OF status ON ledger_conflicts
        WHEN OLD.conflict_id = '${stateConflict.conflictId}'
        BEGIN
          SELECT RAISE(ABORT, 'blocked ledger conflict state update');
        END;
      `));
      assert.throws(
        () => store.resolveConflict({
          conflictOperationId: stateOperationId,
          conflictId: stateConflict.conflictId,
          action: "ACKNOWLEDGE_ISOLATED",
          actorId: "admin",
          reason: "test state rollback",
          now: STARTED_AT + 2_000,
        }),
        /blocked ledger conflict state update/,
      );
      database.write((connection) => connection.exec(
        "DROP TRIGGER test_block_ledger_conflict_resolution",
      ));
      assert.equal(store.conflict(stateConflict.conflictId)?.conflict.status, "OPEN");
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT COUNT(*) AS count FROM ledger_conflict_operations WHERE conflict_operation_id = ?",
        ).get(stateOperationId) as { count: bigint }).count)),
        0,
      );

      const auditOperationId = randomUUID();
      database.write((connection) => connection.exec(`
        CREATE TRIGGER test_block_ledger_conflict_audit
        BEFORE INSERT ON audit_events
        BEGIN
          SELECT RAISE(ABORT, 'blocked ledger conflict audit');
        END;
      `));
      assert.throws(
        () => store.resolveConflict({
          conflictOperationId: auditOperationId,
          conflictId: auditConflict.conflictId,
          action: "ACKNOWLEDGE_ISOLATED",
          actorId: "admin",
          reason: "test audit rollback",
          now: STARTED_AT + 3_000,
        }),
        /blocked ledger conflict audit/,
      );
      database.write((connection) => connection.exec(
        "DROP TRIGGER test_block_ledger_conflict_audit",
      ));
      assert.equal(store.conflict(auditConflict.conflictId)?.conflict.status, "OPEN");
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT COUNT(*) AS count FROM ledger_conflict_operations WHERE conflict_operation_id = ?",
        ).get(auditOperationId) as { count: bigint }).count)),
        0,
      );
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("keeps the immutable existing entry and unblocks reconciliation after duplicate resolution", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const firstRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      store.recordPage({
        ingestRunId: firstRun.ingestRunId,
        page: page(1, 1, false, [
          detail("duplicate-resolution", "10.00", "CREDIT", "2026-08-14 00:01:00"),
        ]),
        evidence: evidence('{"duplicate":1}'),
        now: STARTED_AT + 1_000,
      });
      const secondRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 2_000 });
      assert.equal(store.recordPage({
        ingestRunId: secondRun.ingestRunId,
        page: page(1, 1, false, [
          detail("duplicate-resolution", "11.00", "CREDIT", "2026-08-14 00:01:00"),
        ]),
        evidence: evidence('{"duplicate":2}'),
        now: STARTED_AT + 3_000,
      }).kind, "variant");
      const confirmationRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 4_000,
      });
      const confirmation = store.recordPage({
        ingestRunId: confirmationRun.ingestRunId,
        page: page(1, 1, false, [
          detail("duplicate-resolution", "11.00", "CREDIT", "2026-08-14 00:01:00"),
        ]),
        evidence: evidence('{"duplicate":2}'),
        now: STARTED_AT + 5_000,
      });
      assert.equal(confirmation.normalized[0]?.kind, "conflict");
      const thirdRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 6_000 });
      assert.equal(store.recordPage({
        ingestRunId: thirdRun.ingestRunId,
        page: page(1, 1, false, [
          detail("duplicate-resolution", "12.00", "CREDIT", "2026-08-14 00:01:00"),
        ]),
        evidence: evidence('{"duplicate":3}'),
        now: STARTED_AT + 7_000,
      }).kind, "variant");
      const finalConfirmationRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 8_000,
      });
      const finalConfirmation = store.recordPage({
        ingestRunId: finalConfirmationRun.ingestRunId,
        page: page(1, 1, false, [
          detail("duplicate-resolution", "12.00", "CREDIT", "2026-08-14 00:01:00"),
        ]),
        evidence: evidence('{"duplicate":3}'),
        now: STARTED_AT + 9_000,
      });
      assert.equal(finalConfirmation.normalized[0]?.kind, "conflict");
      const duplicates = store.listOpenConflicts()
        .filter((conflict) => conflict.conflictType === "DUPLICATE_EXTERNAL_ID");
      assert.equal(duplicates.length, 2);
      const firstDuplicate = duplicates[0];
      const lastDuplicate = duplicates[1];
      assert.ok(firstDuplicate);
      assert.ok(lastDuplicate);
      const existing = store.getLedgerEntry("primary", "duplicate-resolution");
      assert.ok(existing);
      const reconciliation = new ReconciliationStore(database);
      ignoreAllAdminWorkItems(database, { operation_id: randomUUID(), type: "LEDGER_CONFLICT" }, { actorId: "admin", now: STARTED_AT + 10_000 });
      assert.equal(adminWorkItemPage(database, { type: "LEDGER_CONFLICT", cursor: null, limit: 20 }).items.length, 0);
      assert.equal(store.listOpenConflicts().filter((conflict) => conflict.conflictType === "DUPLICATE_EXTERNAL_ID").length, 2);
      assert.equal(reconciliation.pendingLedgerPage(null).ledgerEntryIds.includes(existing.ledgerEntryId), false);
      assert.equal(reconciliation.reconcileEntry(existing.ledgerEntryId, STARTED_AT + 10_000).kind, "ignored");

      assert.throws(
        () => store.resolveConflict({
          conflictOperationId: randomUUID(),
          conflictId: firstDuplicate.conflictId,
          action: "ACKNOWLEDGE_ISOLATED",
          actorId: "admin",
          reason: "wrong duplicate action",
          now: STARTED_AT + 11_000,
        }),
        (error: unknown) =>
          error instanceof LedgerConflictError && error.code === "ledger_conflict_action_not_allowed",
      );
      const resolution = store.resolveConflict({
        conflictOperationId: randomUUID(),
        conflictId: firstDuplicate.conflictId,
        action: "KEEP_EXISTING",
        actorId: "admin",
        reason: "retain the first immutable platform fact",
        now: STARTED_AT + 11_000,
      });
      assert.equal(resolution.conflict.status, "RESOLVED");
      assert.equal(resolution.operation.action, "KEEP_EXISTING");
      assert.deepEqual(store.getLedgerEntry("primary", "duplicate-resolution"), existing);
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT COUNT(*) AS count FROM ledger_entries WHERE external_event_id = ?",
        ).get("duplicate-resolution") as { count: bigint }).count)),
        1,
      );
      assert.equal(
        reconciliation.reconcileEntry(existing.ledgerEntryId, STARTED_AT + 12_000).kind,
        "ignored",
      );
      store.resolveConflict({
        conflictOperationId: randomUUID(),
        conflictId: lastDuplicate.conflictId,
        action: "KEEP_EXISTING",
        actorId: "admin",
        reason: "retain the first immutable platform fact",
        now: STARTED_AT + 13_000,
      });
      assert.notEqual(
        reconciliation.reconcileEntry(existing.ledgerEntryId, STARTED_AT + 14_000).kind,
        "ignored",
      );
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("rejects administrator resolution of an open raw-page variant", async () => {
    await withLedgerStore(async ({ store }) => {
      const baseline = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      store.recordPage({
        ingestRunId: baseline.ingestRunId,
        page: page(1, 1, false, [detail("raw-admin-a", "1.00", "CREDIT", "2026-08-14 00:01:00")]),
        evidence: evidence('{"raw-admin":"A"}'),
        now: STARTED_AT + 1_000,
      });
      const changed = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 2_000 });
      assert.equal(store.recordPage({
        ingestRunId: changed.ingestRunId,
        page: page(1, 1, false, [detail("raw-admin-b", "2.00", "CREDIT", "2026-08-14 00:02:00")]),
        evidence: evidence('{"raw-admin":"B"}'),
        now: STARTED_AT + 3_000,
      }).kind, "variant");
      const conflict = store.listOpenConflicts().find(
        (item) => item.conflictType === "RAW_PAGE_VARIANT",
      );
      assert.ok(conflict);
      assert.throws(
        () => store.resolveConflict({
          conflictOperationId: randomUUID(),
          conflictId: conflict.conflictId,
          action: "ACKNOWLEDGE_ISOLATED",
          actorId: "admin",
          reason: "administrator cannot confirm platform page evidence",
          now: STARTED_AT + 4_000,
        }),
        (error: unknown) =>
          error instanceof LedgerConflictError && error.code === "ledger_conflict_action_not_allowed",
      );
    });
  });

  it("preserves input order and declared precision when a leaf repeats one external ID", async () => {
    await withLedgerStore(async ({ store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 3, now: STARTED_AT });
      const rows = [".1", ".100", ".1"].map(fraction =>
        detail("same-leaf", "10.00", "CREDIT", "2026-08-14 00:01:00" + fraction),
      );
      const result = store.recordPage({
        ingestRunId: run.ingestRunId,
        page: page(1, rows.length, false, rows, 3),
        evidence: evidence(JSON.stringify(rows.map(row => row.raw))),
        now: STARTED_AT + 1_000,
      });
      assert.deepEqual(result.normalized.map(row => row.kind), ["created", "conflict", "duplicate"]);
      assert.equal(store.getLedgerEntry("primary", "same-leaf")?.occurredAtPrecisionMilliseconds, 100);
    });
  });

  it("treats a same-millisecond external event with different declared precision as a conflict", async () => {
    await withLedgerStore(async ({ store }) => {
      const firstRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      const first = store.recordPage({
        ingestRunId: firstRun.ingestRunId,
        page: page(1, 1, false, [
          detail("precision-id", "10.00", "CREDIT", "2026-08-14 00:01:00.1"),
        ]),
        evidence: evidence('{"precision":1}'),
        now: STARTED_AT + 1_000,
      });
      assert.equal(first.normalized[0]?.kind, "created");
      assert.equal(store.getLedgerEntry("primary", "precision-id")?.occurredAtPrecisionMilliseconds, 100);

      const secondRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 2_000 });
      const rejected = store.recordPage({
        ingestRunId: secondRun.ingestRunId,
        page: page(1, 1, false, [
          detail("precision-id", "10.00", "CREDIT", "2026-08-14 00:01:00.100"),
        ]),
        evidence: evidence('{"precision":2}'),
        now: STARTED_AT + 3_000,
      });
      assert.equal(rejected.kind, "variant");

      const confirmationRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT + 4_000,
      });
      const conflicting = store.recordPage({
        ingestRunId: confirmationRun.ingestRunId,
        page: page(1, 1, false, [
          detail("precision-id", "10.00", "CREDIT", "2026-08-14 00:01:00.100"),
        ]),
        evidence: evidence('{"precision":2}'),
        now: STARTED_AT + 5_000,
      });
      assert.equal(conflicting.kind, "confirmed_variant");
      assert.equal(conflicting.normalized[0]?.kind, "conflict");
      assert.equal(store.getLedgerEntry("primary", "precision-id")?.state, "UNALLOCATED");
      assert.equal(
        store.listOpenConflicts().some((item) =>
          item.conflictType === "DUPLICATE_EXTERNAL_ID" &&
          item.details.reason === "same external ID has a different declared timestamp precision",
        ),
        true,
      );
    });
  });

  it("keeps raw probes immutable and records a terminal provider error", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      const root = requiredSegment(store.getNextPendingSegment(run.ingestRunId));
      const split = store.recordSegmentPage({
        ingestRunId: run.ingestRunId,
        ingestSegmentId: root.ingestSegmentId,
        page: page(1, 2, true, [detail("probe", "1.00", "CREDIT", WINDOW.start)]),
        evidence: evidence('{"probe":true}'),
        now: STARTED_AT + 1_000,
      });
      assert.throws(
        () => database.write((connection) => connection.prepare(
          "UPDATE provider_raw_pages SET trace_id = 'tampered' WHERE raw_page_id = ?",
        ).run(split.page.rawPageId)),
        /provider raw pages are immutable/,
      );
      const failed = store.recordIngestError({
        ingestRunId: run.ingestRunId,
        pageNo: 1,
        errorKind: "authorization",
        errorCode: "remote_authorization_failed",
        retryable: false,
        evidence: {
          httpStatus: 403,
          headers: { "alipay-request-id": "denied-trace" },
          body: Buffer.from([0, 255, 1]),
          traceId: "denied-trace",
          signatureVerified: false,
        },
        details: { status: 403 },
        now: STARTED_AT + 2_000,
      });
      assert.equal(failed.status, "FAILED");
      assert.equal(failed.failureCode, "remote_authorization_failed");
      assert.equal(store.getCursor()?.nextPageNo, 1);
    });
  });

  it("detects segment ownership damage during database integrity checks", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      store.recordPage({
        ingestRunId: run.ingestRunId,
        page: page(1, 1, false, [detail("integrity-event", "1.00", "CREDIT", "2026-08-14 00:01:00")]),
        evidence: evidence('{"integrity":true}'),
        now: STARTED_AT + 1_000,
      });
      const triggerSql = database.read((connection) => {
        const rows = connection.prepare(
          `SELECT name, sql FROM sqlite_schema
            WHERE type = 'trigger'
              AND name IN ('ingest_segments_identity_immutable', 'ingest_segments_terminal_immutable')`,
        ).all() as Array<{ name: string; sql: string }>;
        return rows;
      });
      database.write((connection) => {
        connection.exec("DROP TRIGGER ingest_segments_identity_immutable");
        connection.exec("DROP TRIGGER ingest_segments_terminal_immutable");
        connection.prepare("UPDATE ingest_segments SET window_end = '2026-08-14 00:59:59'").run();
        for (const trigger of triggerSql) connection.exec(trigger.sql);
      });
      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.ok(integrity.domainViolations >= 1);
      assert.equal(integrity.ok, false);
    });
  });

  it("detects provider raw pages that have no ingest observation", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      assert.equal(database.integrityCheck().ok, true);

      const rawBody = Buffer.from("{}", "utf8");
      database.write((connection) => {
        connection.prepare(
          `INSERT INTO provider_raw_pages(
             raw_page_id, ingest_run_id, provider_account_key, window_start,
             window_end, page_no, page_size, total_size, has_more,
             request_fingerprint, response_fingerprint, http_status,
             trace_id, signature_verified, received_at
           ) VALUES (?, ?, 'primary', ?, ?, 1, 1, 0, 0, ?, ?, 200, NULL, 1, ?)`,
        ).run(
          "00000000-0000-4000-8000-000000000001",
          run.ingestRunId,
          WINDOW.start,
          WINDOW.end,
          requestFingerprint("primary", WINDOW.start, WINDOW.end, 1, 1),
          responseFingerprint(rawBody),
          STARTED_AT + 1_000,
        );
      });

      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.equal(integrity.domainViolations, 1);
      assert.equal(integrity.ok, false);
    });
  });

  it("clamps ingest writes to durable logical time after a wall-clock rollback", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      const accepted = recordOnlyLeaf(
        store,
        run.ingestRunId,
        page(1, 1, false, [
          detail("clock-page", "1.00", "CREDIT", "2026-08-14 00:01:00"),
        ]),
        '{"clock":"page"}',
        STARTED_AT - 1_000,
      );
      assert.equal(accepted.run.completedAt, STARTED_AT);
      assert.equal(accepted.segment.completedAt, STARTED_AT);
      assert.equal(accepted.cursor.updatedAt, STARTED_AT);

      const failedRun = store.startIngestRun({
        ...WINDOW,
        pageSize: 1,
        now: STARTED_AT - 2_000,
      });
      assert.equal(failedRun.startedAt, STARTED_AT);
      const failed = store.recordIngestError({
        ingestRunId: failedRun.ingestRunId,
        pageNo: 1,
        errorKind: "transport",
        errorCode: "clock_rollback_failure",
        retryable: true,
        now: STARTED_AT - 3_000,
      });
      assert.equal(failed.completedAt, STARTED_AT);
      assert.equal(
        database.read((connection) => Number((connection.prepare(
          "SELECT occurred_at FROM ingest_errors WHERE ingest_run_id = ?",
        ).get(failedRun.ingestRunId) as { occurred_at: bigint }).occurred_at)),
        STARTED_AT,
      );
      assert.equal(database.integrityCheck().ok, true);
    });
  });

  it("detects changed raw, normalized, and error evidence fingerprints", async () => {
    await withLedgerStore(async ({ database, store }) => {
      const run = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT });
      store.recordPage({
        ingestRunId: run.ingestRunId,
        page: page(1, 1, false, [
          detail("fingerprint-event", "1.00", "CREDIT", "2026-08-14 00:01:00"),
        ]),
        evidence: evidence('{"fingerprint":"page"}'),
        now: STARTED_AT + 1_000,
      });
      const failedRun = store.startIngestRun({ ...WINDOW, pageSize: 1, now: STARTED_AT + 2_000 });
      store.recordIngestError({
        ingestRunId: failedRun.ingestRunId,
        pageNo: 1,
        errorKind: "transport",
        errorCode: "fingerprint_test_error",
        retryable: true,
        evidence: {
          httpStatus: 503,
          headers: { "alipay-request-id": "fingerprint-error" },
          body: '{"fingerprint":"error"}',
          traceId: "fingerprint-error",
          signatureVerified: false,
        },
        now: STARTED_AT + 3_000,
      });
      assert.equal(database.integrityCheck().ok, true);

      const triggerSql = database.read((connection) => connection.prepare(
        `SELECT name, sql
           FROM sqlite_schema
          WHERE type = 'trigger'
            AND name IN (
              'provider_raw_pages_no_update',
              'provider_raw_events_no_update',
              'ledger_entries_facts_immutable',
              'ingest_errors_no_update'
            )
          ORDER BY name`,
      ).all() as Array<{ name: string; sql: string }>);
      database.write((connection) => {
        for (const trigger of triggerSql) connection.exec(`DROP TRIGGER ${trigger.name}`);
        connection.prepare(
          `UPDATE provider_raw_pages
              SET request_fingerprint =
                    CASE substr(request_fingerprint, 1, 1)
                      WHEN '0' THEN '1' || substr(request_fingerprint, 2)
                      ELSE '0' || substr(request_fingerprint, 2)
                    END`,
        ).run();
        connection.prepare(
          `UPDATE ledger_entries
              SET semantic_fingerprint =
                CASE substr(semantic_fingerprint, 1, 1)
                  WHEN '0' THEN '1' || substr(semantic_fingerprint, 2)
                  ELSE '0' || substr(semantic_fingerprint, 2)
                END,
                  occurred_at_precision_ms = CASE occurred_at_precision_ms
                    WHEN 1 THEN 10
                    ELSE 1
                  END`,
        ).run();
        for (const trigger of triggerSql) connection.exec(trigger.sql);
      });

      const integrity = database.integrityCheck();
      assert.equal(integrity.schema, "ok");
      assert.equal(integrity.foreignKeyViolations, 0);
      assert.equal(integrity.domainViolations, 3);
      assert.equal(integrity.ok, false);
    });
  });
});

function recordOnlyLeaf(
  store: LedgerStore,
  ingestRunId: string,
  value: AccountLogPageInput,
  body: string,
  now: number,
  rawEvidence: RawPageEvidence = evidence(body),
) {
  const segment = requiredSegment(store.getNextPendingSegment(ingestRunId));
  return store.recordSegmentPage({
    ingestRunId,
    ingestSegmentId: segment.ingestSegmentId,
    page: value,
    evidence: rawEvidence,
    now,
  });
}

function page(
  pageNo: number,
  totalSize: number,
  hasMore: boolean,
  details: readonly AccountLogDetail[],
  pageSize = 1,
): AccountLogPageInput {
  return { pageNo, pageSize, totalSize, hasMore, details };
}

function detail(
  accountLogId: string | null,
  amount: string,
  direction: string,
  occurredAt: string,
  merchantOrderNo: string | null = null,
): AccountLogDetail {
  return {
    raw: { account_log_id: accountLogId, amount, direction, occurred_at: occurredAt },
    accountLogId,
    occurredAt,
    amount,
    direction,
    alipayOrderNo: accountLogId === null ? null : `alipay-${accountLogId}`,
    merchantOrderNo,
    transMemo: null,
    otherAccount: null,
  };
}

function evidence(body: string | Uint8Array, traceId = "trace-1"): RawPageEvidence {
  return {
    httpStatus: 200,
    headers: { "alipay-request-id": traceId },
    body,
    traceId,
    signatureVerified: true,
  };
}

function requiredSegment(segment: IngestSegment | null): IngestSegment {
  assert.ok(segment, "expected a pending ingest segment");
  return segment;
}

function spanMilliseconds(segment: IngestSegment): number {
  return Date.parse(segment.windowEnd.replace(" ", "T") + "+08:00") -
    Date.parse(segment.windowStart.replace(" ", "T") + "+08:00");
}

function databaseCounts(database: AppDatabase) {
  return database.read((connection) => {
    const row = connection.prepare(
      `SELECT
         (SELECT COUNT(*) FROM provider_raw_pages) AS pages,
         (SELECT COUNT(*) FROM provider_raw_events) AS events,
         (SELECT COUNT(*) FROM ledger_entries) AS entries,
         (SELECT COUNT(*) FROM ingest_run_page_observations) AS observations,
         (SELECT COUNT(*) FROM ingest_segments) AS segments`,
    ).get() as Record<string, bigint | number>;
    return {
      pages: Number(row.pages),
      events: Number(row.events),
      entries: Number(row.entries),
      observations: Number(row.observations),
      segments: Number(row.segments),
    };
  });
}

function insertSyntheticRawPage(
  connection: DatabaseSync,
  input: {
    readonly rawPageId: string;
    readonly ingestRunId: string;
    readonly windowStart: string;
    readonly windowEnd: string;
    readonly body: string;
    readonly now: number;
  },
): void {
  const body = Buffer.from(input.body, "utf8");
  connection.prepare(
    `INSERT INTO provider_raw_pages(
       raw_page_id, ingest_run_id, provider_account_key, window_start,
       window_end, page_no, page_size, total_size, has_more,
       request_fingerprint, response_fingerprint, http_status,
       trace_id, signature_verified, received_at
     ) VALUES (?, ?, 'primary', ?, ?, 1, 1, 0, 0, ?, ?, 200, NULL, 1, ?)`,
  ).run(
    input.rawPageId,
    input.ingestRunId,
    input.windowStart,
    input.windowEnd,
    requestFingerprint("primary", input.windowStart, input.windowEnd, 1, 1),
    responseFingerprint(body),
    input.now,
  );
}

function insertSyntheticObservation(
  connection: DatabaseSync,
  input: {
    readonly ingestRunId: string;
    readonly ingestSegmentId: string;
    readonly rawPageId: string;
    readonly disposition: "PROCESSED" | "REJECTED_VARIANT";
    readonly attempt?: number;
    readonly sequence: number;
    readonly now: number;
  },
): void {
  connection.prepare(
    `INSERT INTO ingest_run_page_observations(
       ingest_run_id, ingest_segment_id, raw_page_id, observation_attempt, observation_kind,
       http_status, headers_json, trace_id, signature_verified, observed_at,
       disposition, observation_sequence, transition_enforced
     ) VALUES (?, ?, ?, ?, 'ACCEPTED_LEAF', 200, '{}', NULL, 1, ?, ?, ?, 1)`,
  ).run(
    input.ingestRunId,
    input.ingestSegmentId,
    input.rawPageId,
    input.attempt ?? 1,
    input.now,
    input.disposition,
    input.sequence,
  );
}

type LedgerStoreTestOperation = (
  context: { readonly database: AppDatabase; readonly store: LedgerStore },
) => Promise<void>;

async function withLedgerStore(operation: LedgerStoreTestOperation, bindIdentity = true): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), "perpay-ledger-store-"));
  const database = await AppDatabase.open(join(directory, "database.sqlite3"));
  try {
    const store = new LedgerStore(database);
    if (bindIdentity) store.bindProviderIdentity(PROVIDER_IDENTITY, STARTED_AT);
    await operation({ database, store });
  } finally {
    database.close();
    rmSync(directory, { recursive: true, force: true });
  }
}

async function withUnboundLedgerStore(operation: LedgerStoreTestOperation): Promise<void> {
  await withLedgerStore(operation, false);
}
