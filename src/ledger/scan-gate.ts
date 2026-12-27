import type { AppDatabase } from "../database/database.ts";
import { assertChangedOnce, statementFor } from "../database/statement.ts";

export interface LedgerScanGate {
  completedAt: number;
  protectedUntil: number;
  continuation: boolean;
}

const loadGate = statementFor(`
  SELECT completed_at, protected_until, continuation FROM ledger_scan_gate WHERE provider_account_key = ?
`);
const saveGate = statementFor(`
  INSERT INTO ledger_scan_gate(provider_account_key, completed_at, protected_until, continuation)
  VALUES (?, ?, ?, ?)
  ON CONFLICT(provider_account_key) DO UPDATE SET
    completed_at = excluded.completed_at,
    protected_until = excluded.protected_until,
    continuation = excluded.continuation
`);

/** Account-scoped schedule state survives configuration reloads and process restarts. */
export function ledgerScanGate(database: AppDatabase, accountKey: string) {
  return {
    read(): LedgerScanGate | null {
      const row = database.read(db => loadGate(db).get(accountKey));
      return row ? {
        completedAt: Number(row.completed_at),
        protectedUntil: Number(row.protected_until),
        continuation: Number(row.continuation) === 1,
      } : null;
    },
    write(state: LedgerScanGate): void {
      database.write(db => {
        const { changes } = saveGate(db).run(accountKey, state.completedAt, state.protectedUntil, Number(state.continuation));
        assertChangedOnce(changes, "ledger scan schedule");
      });
    },
  };
}
