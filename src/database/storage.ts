// SPDX-License-Identifier: MIT
import { DatabaseSync } from "node:sqlite";
import { sqliteFileSize } from "../infrastructure/storage/capacity.ts";

const INVALID_FILE = "database storage must use ordinary files with one link";

export interface DatabaseStoragePages {
  readonly databaseBytes: number;
  readonly walBytes: number;
  readonly journalBytes: number;
  readonly totalBytes: number;
  readonly pageSize: number;
  readonly pageCount: number;
  readonly freePages: number;
  readonly usedBytes: number;
  readonly reclaimableBytes: number;
}

export interface DatabaseTableStorage {
  readonly name: string;
  readonly rows: number;
  readonly tableBytes: number | null;
  readonly indexBytes: number | null;
}

export interface DatabaseStorage extends DatabaseStoragePages {
  readonly dbstatAvailable: boolean;
  readonly tables: readonly DatabaseTableStorage[];
}

export function readDatabaseStoragePages(database: DatabaseSync, path: string): DatabaseStoragePages {
  const pageSize = Number(database.prepare("PRAGMA page_size").get()!.page_size);
  const pageCount = Number(database.prepare("PRAGMA page_count").get()!.page_count);
  const freePages = Number(database.prepare("PRAGMA freelist_count").get()!.freelist_count);
  const databaseBytes = Number(sqliteFileSize(path, "", INVALID_FILE));
  const walBytes = Number(sqliteFileSize(path, "-wal", INVALID_FILE));
  const journalBytes = Number(sqliteFileSize(path, "-journal", INVALID_FILE));
  return {
    databaseBytes, walBytes, journalBytes, totalBytes: databaseBytes + walBytes + journalBytes,
    pageSize, pageCount, freePages, usedBytes: (pageCount - freePages) * pageSize, reclaimableBytes: freePages * pageSize,
  };
}

/** Counts and page allocation share one read snapshot, including committed WAL pages. */
export function inspectDatabaseStorage(path: string): DatabaseStorage {
  sqliteFileSize(path, "", INVALID_FILE);
  const database = new DatabaseSync(path, { readOnly: true, defensive: true, readBigInts: true, timeout: 5_000 });
  try {
    database.exec("BEGIN");
    const schema = database.prepare("SELECT name, tbl_name, type FROM sqlite_schema WHERE type IN ('table', 'index')").all();
    const tables = schema.filter(row => row.type === "table")
      .map(row => String(row.name)).filter(name => !name.toLowerCase().startsWith("sqlite_"));
    if (!tables.includes("schema_migrations") || !tables.includes("payment_orders")) throw new Error("storage inspection requires an existing PerPay database");
    const dbstatAvailable = database.prepare("SELECT 1 FROM pragma_module_list WHERE name = 'dbstat'").get() !== undefined;
    const allocations = dbstatAvailable
      ? new Map(database.prepare("SELECT name, pgsize FROM dbstat WHERE aggregate = TRUE").all().map(row => [String(row.name), Number(row.pgsize)]))
      : null;
    const indexes = Map.groupBy(schema.filter(row => row.type === "index"), row => row.tbl_name);
    const result: DatabaseStorage = {
      ...readDatabaseStoragePages(database, path), dbstatAvailable,
      tables: tables.map(name => ({
        name,
        rows: Number(database.prepare(`SELECT count(*) AS count FROM "${name.replaceAll('"', '""')}"`).get()!.count),
        tableBytes: allocations?.get(name) ?? (allocations ? 0 : null),
        indexBytes: allocations ? (indexes.get(name) ?? [])
          .reduce((sum, row) => sum + (allocations.get(String(row.name)) ?? 0), 0) : null,
      })).sort((left, right) =>
        ((right.tableBytes ?? 0) + (right.indexBytes ?? 0)) - ((left.tableBytes ?? 0) + (left.indexBytes ?? 0)) ||
        right.rows - left.rows || (left.name < right.name ? -1 : left.name > right.name ? 1 : 0)),
    };
    database.exec("COMMIT");
    return result;
  } finally {
    database.close();
  }
}
