import { cursorFingerprint, decodeCursorParts, encodeCursorParts } from "./list-cursor.ts";
import type { AppDatabase } from "../database/database.ts";
import { statementFor } from "../database/statement.ts";
import {
  ADMIN_LEDGER_SORT_FIELDS, validLedgerPosition, type AdminLedgerAssociationStatus, type AdminLedgerCursor,
  type AdminLedgerQuery, type AdminLedgerSort,
} from "../ledger/admin-query.ts";
import { LEDGER_ENTRY_STATES, type LedgerEntryState } from "../ledger/model.ts";
import { providerEndpoint, type ProviderEnvironment } from "../settings/model.ts";
import { createdDateRange, CreatedDateError } from "../shared/created-dates.ts";
import { ListQueryError, normalizeKeyword } from "../shared/list-query.ts";

type ReadDatabase = Pick<AppDatabase, "read">;
export interface AdminLedgerPageQuery extends AdminLedgerQuery {
  readonly q: string;
  readonly sortBy: AdminLedgerSort;
  readonly sortOrder: "asc" | "desc";
  readonly limit: number;
  readonly cursor: AdminLedgerCursor | null;
}
const QUERY_KEYS = new Set([
  "q", "direction", "state", "occurred_from", "occurred_to", "min_amount_cents",
  "max_amount_cents", "sort_by", "sort_order", "limit", "cursor",
  "association_status", "has_reversals", "associated_from", "associated_to",
  "alipay_account_id",
]);
const CURSOR_PREFIX = "perpay:admin-ledger:v1";
const EXTENDED_CURSOR_PREFIX = "perpay:admin-ledger:v2";

const sourceEndpoint = statementFor(`
  SELECT binding.provider_endpoint FROM ledger_entries AS entry
  JOIN provider_account_bindings AS binding USING (provider_account_key)
  WHERE entry.ledger_entry_id = ?`);

/** Detail lookup follows the real source identity, independent of current settings. */
export function adminLedgerEntryEnvironment(database: ReadDatabase, ledgerEntryId: string): ProviderEnvironment | null {
  const endpoint = database.read(db => sourceEndpoint(db).get(ledgerEntryId)?.provider_endpoint);
  if (endpoint === providerEndpoint("PRODUCTION")) return "PRODUCTION";
  if (endpoint === providerEndpoint("SANDBOX")) return "SANDBOX";
  return null;
}

const hasAccounts = statementFor("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'alipay_accounts'");
const historicalAccount = statementFor(`
  SELECT generation.account_id AS alipay_account_id, account.name AS alipay_account_name
    FROM ledger_entries AS entry
    LEFT JOIN alipay_account_generations AS generation USING (provider_account_key)
    LEFT JOIN alipay_accounts AS account ON account.account_id = generation.account_id
   WHERE entry.ledger_entry_id = ?`);

/** Resolve this raw entry's historical account generation, including retained tombstones. */
export function adminLedgerEntryAccount(database: ReadDatabase, ledgerEntryId: string) {
  const row = database.read(db => hasAccounts(db).get() ? historicalAccount(db).get(ledgerEntryId) : undefined);
  return (row as { alipay_account_id: string | null; alipay_account_name: string | null } | undefined)
    ?? { alipay_account_id: null, alipay_account_name: null };
}

export function readAdminLedgerPageQuery(values: URLSearchParams, environment: ProviderEnvironment | null): AdminLedgerPageQuery {
  for (const key of values.keys()) {
    if (!QUERY_KEYS.has(key) || values.getAll(key).length !== 1) {
      throw new ListQueryError("流水筛选条件无效或重复，请重新设置筛选条件");
    }
  }
  const sortBy = values.get("sort_by") ?? "occurred_at";
  const alipayAccountId = values.get("alipay_account_id");
  if (alipayAccountId !== null && !/^[A-Za-z0-9][A-Za-z0-9._-]{2,63}$/.test(alipayAccountId)) throw new ListQueryError("收款账号筛选无效，请重新选择");
  if (!ADMIN_LEDGER_SORT_FIELDS.includes(sortBy as AdminLedgerSort)) throw new ListQueryError("流水排序方式无效，请重新选择");
  const sortOrder = values.get("sort_order") ?? "desc";
  if (sortOrder !== "asc" && sortOrder !== "desc") throw new ListQueryError("流水排序方向无效，请重新选择");
  const limitText = values.get("limit") ?? "20";
  if (!/^[1-9][0-9]{0,2}$/.test(limitText) || Number(limitText) > 100) throw new ListQueryError("流水每页条数须为 1 至 100");
  const direction = values.get("direction");
  if (direction !== null && direction !== "CREDIT" && direction !== "DEBIT") throw new ListQueryError("请选择收入或支出，或清除收支筛选");
  const state = values.get("state");
  if (state !== null && !LEDGER_ENTRY_STATES.includes(state as LedgerEntryState)) throw new ListQueryError("PerPay 处理状态筛选无效，请重新选择");
  const associationStatus = values.get("association_status");
  if (associationStatus !== null && !["UNMATCHED", "MATCHED", "MULTIPLE"].includes(associationStatus)) throw new ListQueryError("收款关联状态筛选无效，请重新选择");
  const hasReversals = values.get("has_reversals");
  if (hasReversals !== null && hasReversals !== "true" && hasReversals !== "false") throw new ListQueryError("关联撤销历史筛选无效，请重新选择");
  const occurredFrom = values.get("occurred_from") ?? undefined;
  const occurredTo = values.get("occurred_to") ?? undefined;
  const associatedFrom = values.get("associated_from") ?? undefined;
  const associatedTo = values.get("associated_to") ?? undefined;
  try {
    createdDateRange(occurredFrom, occurredTo);
    createdDateRange(associatedFrom, associatedTo);
  } catch (error) {
    if (error instanceof CreatedDateError) throw new ListQueryError(error.message);
    throw error;
  }
  const amount = (key: string) => {
    const value = values.get(key);
    if (value === null) return undefined;
    if (!/^(0|[1-9][0-9]{0,11})$/.test(value) || Number(value) > 999_999_999_999) throw new ListQueryError("流水金额范围无效，请重新设置金额筛选");
    return Number(value);
  };
  const minAmountCents = amount("min_amount_cents"), maxAmountCents = amount("max_amount_cents");
  if (minAmountCents !== undefined && maxAmountCents !== undefined && minAmountCents > maxAmountCents) throw new ListQueryError("流水最小金额不能大于最大金额");
  const query: AdminLedgerPageQuery = {
    ...(alipayAccountId !== null ? { alipayAccountId } : {}),
    environment, q: normalizeKeyword(values.get("q") ?? ""), sortBy: sortBy as AdminLedgerSort, sortOrder, limit: Number(limitText), cursor: null,
    ...(direction !== null ? { direction } : {}),
    ...(state !== null ? { state: state as LedgerEntryState } : {}),
    ...(associationStatus !== null ? { associationStatus: associationStatus as AdminLedgerAssociationStatus } : {}),
    ...(hasReversals !== null ? { hasReversals: hasReversals === "true" } : {}),
    ...(occurredFrom !== undefined ? { occurredFrom, occurredTo: occurredTo! } : {}),
    ...(associatedFrom !== undefined ? { associatedFrom, associatedTo: associatedTo! } : {}),
    ...(minAmountCents !== undefined ? { minAmountCents } : {}),
    ...(maxAmountCents !== undefined ? { maxAmountCents } : {}),
  };
  const cursor = values.get("cursor");
  return cursor === null ? query : { ...query, cursor: decodeAdminLedgerCursor(cursor, query) };
}

function fingerprint(query: AdminLedgerPageQuery, legacy = false): string {
  const values: unknown[] = [
    query.environment, query.q, query.direction ?? null, query.state ?? null,
    query.occurredFrom ?? null, query.occurredTo ?? null,
    query.minAmountCents ?? null, query.maxAmountCents ?? null,
    query.sortBy, query.sortOrder, query.limit,
  ];
  if (!legacy) values.push(query.associationStatus ?? null, query.hasReversals ?? null, query.associatedFrom ?? null, query.associatedTo ?? null);
  if (query.alipayAccountId !== undefined) values.push(query.alipayAccountId);
  return cursorFingerprint(values);
}

function legacyQuery(query: AdminLedgerPageQuery): boolean {
  return query.alipayAccountId === undefined && query.sortBy === "occurred_at" && query.associationStatus === undefined && query.hasReversals === undefined &&
    query.associatedFrom === undefined && query.associatedTo === undefined;
}

export function encodeAdminLedgerCursor(position: AdminLedgerCursor | null, query: AdminLedgerPageQuery): string | null {
  const legacy = legacyQuery(query);
  return position ? encodeCursorParts([
    legacy ? CURSOR_PREFIX : EXTENDED_CURSOR_PREFIX, fingerprint(query, legacy),
    "sort_value" in position ? position.sort_value : position.occurred_at_ms, position.external_event_id,
  ]) : null;
}

function decodeAdminLedgerCursor(value: string, query: AdminLedgerPageQuery): AdminLedgerCursor {
  const invalid = () => new ListQueryError("翻页信息无效或与当前筛选不符，请返回第一页重新查询");
  const parts = decodeCursorParts(value, 4096, invalid);
  if (!Array.isArray(parts) || parts.length !== 4) throw invalid();
  const legacy = parts[0] === CURSOR_PREFIX;
  if ((legacy ? !legacyQuery(query) : parts[0] !== EXTENDED_CURSOR_PREFIX) ||
      parts[1] !== fingerprint(query, legacy) || !validLedgerPosition(query, parts[2], parts[3])) throw invalid();
  return query.sortBy === "occurred_at"
    ? { occurred_at_ms: parts[2], external_event_id: parts[3] }
    : { sort_value: parts[2], external_event_id: parts[3] };
}
