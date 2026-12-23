import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { DatabaseSync } from "node:sqlite";
import { describe, it } from "node:test";
import {
  LEGACY_MIGRATIONS_V1_TO_V52,
  V51_SCHEMA_CATALOG_SHA256,
  V52_SCHEMA_CATALOG_SHA256,
} from "../src/database/legacy-manifest.ts";
import {
  BASELINE_V53_MIGRATION,
  BASELINE_V54_MIGRATION,
  BASELINE_V55_MIGRATION,
  BASELINE_V56_MIGRATION,
  UPGRADE_MIGRATIONS,
  migrationChecksum,
  migrations,
} from "../src/database/migrations.ts";
import { DATABASE_COMPATIBILITY } from "../src/version.ts";
import { APP_LEASE_DDL, createV1Database } from "./v1-schema-fixture.ts";

// Immutable checksums of released migrations v1..v38 (historical prefix lock) plus v51/v52.
const publishedChecksums = [
  { version: 1, name: "initial_system_schema", checksum: "518bfb4254174d21918d7723ad3ec976e2b6fe1902ad88ed32c7aa5e2a5cdf5b" },
  { version: 2, name: "identity_and_audit_schema", checksum: "6c585aec183dd7b1035663a4f0fffb4ef85aac9ba1dfb32393cf1bd71386a98a" },
  { version: 24, name: "checkout_and_dashboard_display_settings", checksum: "daa5772e8ff19af53e6b5df0547bacb1b88787b2f1f6a122a90327e366389086" },
  { version: 34, name: "multi_business_websites", checksum: "7ac86c4d948f23c6ee1986b362ba3f9347291f034426f05e0b15b53aa3e130ea" },
  { version: 37, name: "multiple_alipay_accounts", checksum: "5e289d1b4609a1f491f5fd51f2e9b440c1fb8b2d553db19ec8025bde744811b7" },
  { version: 38, name: "alipay_account_deletion_tombstones", checksum: "77fb847341e01f35cbf3c45b6ee9533b0398780a312b70afe70c0fde6f68ce7a" },
  { version: 52, name: "checkout_display_v2_contract", checksum: "9142c2c81b71c5ebc924950ba0921a8ddb89b8fbc5b2255be77878200e78969c" },
] as const;

function schemaCatalog(connection: DatabaseSync): string {
  return JSON.stringify(
    connection
      .prepare(
        `SELECT type, name, tbl_name AS table_name, sql
           FROM sqlite_schema
          WHERE sql IS NOT NULL
            AND name NOT GLOB 'sqlite_*'
            AND name != 'schema_migrations'
          ORDER BY type, name`,
      )
      .all(),
  );
}

describe("published migration catalog", () => {
  it("retains contiguous immutable v1..v52 manifest entries and matching upgrade checksums", () => {
    assert.equal(LEGACY_MIGRATIONS_V1_TO_V52.length, 52);
    for (const [index, entry] of LEGACY_MIGRATIONS_V1_TO_V52.entries()) {
      assert.equal(entry.version, index + 1);
      assert.match(entry.checksum, /^[0-9a-f]{64}$/);
    }
    for (const expected of publishedChecksums) {
      assert.deepEqual(LEGACY_MIGRATIONS_V1_TO_V52[expected.version - 1], expected);
    }
    assert.deepEqual(
      UPGRADE_MIGRATIONS.map((migration) => migration.version),
      [52, 53, 54, 55, 56],
    );
    assert.equal(
      migrationChecksum(UPGRADE_MIGRATIONS[0]!),
      LEGACY_MIGRATIONS_V1_TO_V52[51]!.checksum,
    );
    assert.equal(
      migrationChecksum(UPGRADE_MIGRATIONS[1]!),
      "8b01f4dc0ac1197cf98a286a11c5d7d184732afd9582240436a0edaad028d83c",
    );
    assert.equal(migrationChecksum(UPGRADE_MIGRATIONS[2]!), "285e16e89a205ca11f932d7789d98858ca5ac57cc7303731e1709ed7920854ec");
    assert.equal(migrationChecksum(UPGRADE_MIGRATIONS[3]!), "a307dd72582b3da2003af9d62d15a80b2e4a80ecb84f4a6feea37dd4083cb21b");
    assert.equal(migrationChecksum(UPGRADE_MIGRATIONS[4]!), "17c0e6c0419eb14b95d1c749f7814960c697e01a281e5130f9ad3e13531ebae5");
    assert.equal(migrationChecksum(BASELINE_V55_MIGRATION), "018e1d1bbe3ff61d3173d6f3812a441e1a48276bd120451afa5e0b47f3ef9f1d");
    assert.equal(migrationChecksum(BASELINE_V56_MIGRATION), "4504fee08e716a81b23a43a84b31505dfaefbf05161772c622bd833081f703d6");
    assert.equal(migrationChecksum(BASELINE_V54_MIGRATION), "6d377f768ef9ed85ad371d1bc5599589d030ee8f7666ec0956c7cfaa2fd63759");
    assert.equal(migrationChecksum(BASELINE_V53_MIGRATION), "085ebf857ea715a1d8cfeaf83e00aaec5fd9a40c857d0aea23d6762c06d1fd1e");
  });

  it("only accepts 1.2.0 and the current schema (54..56)", () => {
    assert.deepEqual(DATABASE_COMPATIBILITY, { minimum: 54, maximum: 56 });
    assert.equal(DATABASE_COMPATIBILITY.maximum, migrations.at(-1)?.version);
    assert.equal(BASELINE_V56_MIGRATION.version, DATABASE_COMPATIBILITY.maximum);
    assert.equal(BASELINE_V55_MIGRATION.name, "v55_baseline");
    assert.equal(BASELINE_V54_MIGRATION.name, "v54_baseline");
  });

  it("matches v56 baseline catalog byte-for-byte with upgraded v54 and v55 baselines", () => {
    const fresh = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true, readBigInts: true });
    try {
      fresh.exec(APP_LEASE_DDL);
      fresh.exec(BASELINE_V56_MIGRATION.sql);
      const baselineCatalog = schemaCatalog(fresh);
      for (const source of [BASELINE_V54_MIGRATION, BASELINE_V55_MIGRATION] as const) {
        const upgraded = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true, readBigInts: true });
        try {
          upgraded.exec(APP_LEASE_DDL);
          upgraded.exec(source.sql);
          upgraded.exec("PRAGMA foreign_keys = OFF;");
          for (const migration of UPGRADE_MIGRATIONS.filter((item) => item.version > source.version && item.version <= 56)) {
            upgraded.exec(migration.sql);
          }
          assert.deepEqual(upgraded.prepare("PRAGMA foreign_key_check").all(), []);
          upgraded.exec("PRAGMA foreign_keys = ON;");
          assert.equal(schemaCatalog(upgraded), baselineCatalog);
        } finally {
          upgraded.close();
        }
      }
    } finally {
      fresh.close();
    }
  });

  it("matches v54 baseline catalog byte-for-byte with upgraded v1.0.0 (v51), v1.1.0 (v52), and v53 baseline schemas", () => {
    const fresh = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true, readBigInts: true });
    try {
      fresh.exec(APP_LEASE_DDL);
      fresh.exec(BASELINE_V54_MIGRATION.sql);
      const baselineCatalog = schemaCatalog(fresh);

      for (const startVersion of [51, 52] as const) {
        const legacy = createV1Database(":memory:", { schemaVersion: startVersion, journalMode: "DELETE" });
        try {
          const legacyHash = createHash("sha256").update(schemaCatalog(legacy.connection), "utf8").digest("hex");
          assert.equal(
            legacyHash,
            startVersion === 51 ? V51_SCHEMA_CATALOG_SHA256 : V52_SCHEMA_CATALOG_SHA256,
          );
          legacy.connection.exec("PRAGMA foreign_keys = OFF;");
          for (const migration of UPGRADE_MIGRATIONS.filter((item) => item.version > startVersion && item.version <= 54)) {
            legacy.connection.exec(migration.sql);
          }
          assert.deepEqual(legacy.connection.prepare("PRAGMA foreign_key_check").all(), []);
          legacy.connection.exec("PRAGMA foreign_keys = ON;");
          assert.equal(schemaCatalog(legacy.connection), baselineCatalog);
        } finally {
          legacy.owner.close();
        }
      }

      const v53Baseline = new DatabaseSync(":memory:", { enableForeignKeyConstraints: true, readBigInts: true });
      try {
        v53Baseline.exec(APP_LEASE_DDL);
        v53Baseline.exec(BASELINE_V53_MIGRATION.sql);
        v53Baseline.exec("PRAGMA foreign_keys = OFF;");
        for (const migration of UPGRADE_MIGRATIONS.filter((item) => item.version === 54)) {
          v53Baseline.exec(migration.sql);
        }
        assert.deepEqual(v53Baseline.prepare("PRAGMA foreign_key_check").all(), []);
        v53Baseline.exec("PRAGMA foreign_keys = ON;");
        assert.equal(schemaCatalog(v53Baseline), baselineCatalog);
      } finally {
        v53Baseline.close();
      }
    } finally {
      fresh.close();
    }
  });
});
