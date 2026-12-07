import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";

import { AppDatabase } from "../src/database/database.ts";
import { OrderStore } from "../src/database/order-store.ts";
import { fingerprintCollectionCodeProfile } from "../src/orders/collection-profile.ts";
import {
  createOrderRequestSchema,
  fingerprintCreateOrderRequest,
} from "../src/orders/model.ts";
import { digestIdempotencyKey } from "../src/orders/service.ts";
import { seedFixedSite } from "./fixed-site-fixture.ts";

const API_CLIENT_ID = "default";

describe("checkout token key lifecycle", () => {
  it("rejects startup when a retired checkout key no longer reproduces its token", async () => {
    await withDirectory("perpay-retired-checkout-key-", async (directory) => {
      const databasePath = join(directory, "database.sqlite3");
      const database = await AppDatabase.open(databasePath);
      const rotationMilliseconds = 60_000;
      let now = database.read((connection) => {
        const key = connection
          .prepare(
            `SELECT activated_at
               FROM checkout_token_keys
              WHERE retired_at IS NULL`,
          )
          .get() as { activated_at: bigint | number };
        const clock = connection
          .prepare("SELECT last_now_ms FROM order_clock WHERE singleton_key = 1")
          .get() as { last_now_ms: bigint | number };
        return Math.max(Number(key.activated_at), Number(clock.last_now_ms));
      });
      try {
        seedFixedSite(database, API_CLIENT_ID, now);
        const store = new OrderStore(database, () => now, rotationMilliseconds);
        syncProfile(store, "https://qr.example.test/retired-key-tamper");
        const first = store.createOrder(createStoredOrderInput(
          "retired-key-first",
          "retired-key-first",
          1_000,
        ));
        assert.equal(first.kind, "created");
        if (first.kind !== "created") return;

        const activatedAt = database.read((connection) => Number((connection
          .prepare("SELECT activated_at FROM checkout_token_keys WHERE key_version = 1")
          .get() as { activated_at: bigint | number }).activated_at));
        now = activatedAt + rotationMilliseconds;
        const second = store.createOrder(createStoredOrderInput(
          "retired-key-second",
          "retired-key-second",
          2_000,
        ));
        assert.equal(second.kind, "created");
        assert.deepEqual(
          database.read((connection) => connection
            .prepare(
              `SELECT key_version, retired_at IS NULL AS active
                 FROM checkout_token_keys
                ORDER BY key_version`,
            )
            .all()
            .map((row) => {
              const typed = row as Record<string, bigint | number>;
              return [Number(typed.key_version), Number(typed.active)] as const;
            })),
          [[1, 0], [2, 1]],
        );
      } finally {
        database.close();
      }

      const raw = new DatabaseSync(databasePath);
      try {
        const trigger = raw
          .prepare(
            `SELECT sql
               FROM sqlite_schema
              WHERE type = 'trigger' AND name = 'checkout_token_keys_valid_update'`,
          )
          .get() as { sql: string } | undefined;
        assert.ok(trigger?.sql);
        raw.exec("DROP TRIGGER checkout_token_keys_valid_update");
        try {
          const result = raw
            .prepare(
              `UPDATE checkout_token_keys
                  SET key_material = zeroblob(32)
                WHERE key_version = 1 AND retired_at IS NOT NULL`,
            )
            .run();
          assert.equal(Number(result.changes), 1);
        } finally {
          raw.exec(trigger.sql);
        }
      } finally {
        raw.close();
      }

      await assert.rejects(
        () => AppDatabase.open(databasePath),
        /checkout token key history does not match persisted checkout sessions/,
      );
    });
  });
});

function syncProfile(store: OrderStore, codePayload: string): void {
  const profile = fingerprintCollectionCodeProfile(codePayload);
  store.syncCollectionProfile({
    codePayload,
    payloadFingerprint: profile.payloadFingerprint,
    profileFingerprint: profile.profileFingerprint,
  });
}

function createStoredOrderInput(
  idempotencyKey: string,
  merchantOrderNumber: string,
  amountCents: number,
) {
  const request = createOrderRequestSchema.parse({
    idempotency_key: idempotencyKey,
    merchant_order_no: merchantOrderNumber,
    amount_cents: amountCents,
    product_name: merchantOrderNumber,
  });
  return {
    apiClientId: API_CLIENT_ID,
    request,
    idempotencyKeyDigest: digestIdempotencyKey(API_CLIENT_ID, request.idempotency_key),
    requestFingerprint: fingerprintCreateOrderRequest(request),
    ttlMilliseconds: 300_000,
    amountOffsetMaximumCents: 99,
  } as const;
}

async function withDirectory(
  prefix: string,
  operation: (directory: string) => Promise<void>,
): Promise<void> {
  const directory = mkdtempSync(join(tmpdir(), prefix));
  try {
    await operation(directory);
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
