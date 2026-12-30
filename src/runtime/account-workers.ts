// SPDX-License-Identifier: MIT
import type { AlipayAccountSnapshot } from "../alipay-accounts/model.ts";
import type { LedgerIngestScheduler } from "../ledger/scheduler.ts";
import { isProductionProvider } from "../settings/model.ts";
import { disabledLedgerHealth, type RevisionedLedgerHealth } from "./health.ts";
import { LedgerManualScanner, type LedgerManualScanRequest, type LedgerManualScanStatus } from "./ledger-manual-scan.ts";

export interface AccountWorker {
  readonly account: AlipayAccountSnapshot;
  readonly scheduler: LedgerIngestScheduler;
  readonly manualScanner: LedgerManualScanner;
}

type Slot =
  | { state: "active" | "stopping"; worker: AccountWorker }
  | { state: "paused"; health: RevisionedLedgerHealth; request: LedgerManualScanRequest | null };

/** The controller serializes mutations. Keep ownership until the provider's
 * last deadline is durable, including when a settings update rolls back. */
export class AccountWorkers {
  readonly #slots = new Map<string, Slot>();
  readonly #changes = new Map<string, symbol>();

  begin(id: string) {
    this.#changes.set(id, Symbol());
  }

  // Capture the change when resume is requested, before joining the queue.
  resume(id: string) {
    const change = this.#changes.get(id);
    return () => {
      if (this.#changes.get(id) !== change) return false;
      this.#changes.delete(id);
      return true;
    };
  }

  changing(id: string) {
    return this.#changes.has(id) || this.#slots.get(id)?.state === "stopping";
  }

  get(id: string) {
    const slot = this.#slots.get(id);
    return slot?.state === "active" ? slot.worker : undefined;
  }

  *active() {
    for (const slot of this.#slots.values()) if (slot.state === "active") yield slot.worker;
  }

  switchHealth(id: string) {
    const slot = this.#slots.get(id);
    if (slot?.state === "paused") return slot.health;
    if (slot?.state !== "active") return disabledLedgerHealth;
    return { enabled: true, paymentRevision: slot.worker.account.revision, ...slot.worker.scheduler.health() };
  }

  // An unqualified request is unambiguous only for a single account. A
  // transitioning neighbour must never implicitly redirect a buyer or admin.
  selectedId(id?: string) {
    if (id) return id;
    if (this.#slots.size !== 1) return undefined;
    const single = this.#slots.keys().next().value;
    if (this.#changes.size > 1 || (this.#changes.size === 1 && single && !this.#changes.has(single))) return undefined;
    return single;
  }

  manualStatus(id: string | undefined, blocked: "stopped" | "transitioning" | null): LedgerManualScanStatus {
    const selected = this.selectedId(id);
    const slot = selected ? this.#slots.get(selected) : undefined;
    const health = slot?.state === "active" ? slot.worker.scheduler.health() : undefined;
    let reason: LedgerManualScanStatus["unavailable_reason"] = blocked;
    if (reason === null) {
      if (selected && this.changing(selected)) reason = "transitioning";
      else if (!health) reason = "not_configured";
      else if (health.state === "stopped") reason = "stopped";
      else if (health.lastErrorCode === "scan_schedule_unavailable") reason = "storage_unavailable";
    }
    const request = slot?.state === "paused" ? slot.request : slot?.worker.manualScanner.get() ?? null;
    return { available: reason === null, unavailable_reason: reason, request };
  }

  invalidate(failures?: unknown[]) {
    for (const worker of this.active()) {
      try { worker.manualScanner.invalidate(); }
      catch (error) {
        if (!failures) throw error;
        failures.push(error);
      }
    }
  }

  async pause(id: string) {
    const slot = this.#slots.get(id);
    if (!slot || slot.state === "paused") return;
    slot.state = "stopping";
    const { manualScanner, scheduler, account } = slot.worker;
    manualScanner.invalidate();
    await scheduler.stop();
    this.#slots.set(id, {
      state: "paused",
      health: { enabled: true, paymentRevision: account.revision, ...scheduler.health() },
      request: manualScanner.get(),
    });
  }

  // Only retry the original worker. Another account may already be running
  // its replacement by the time a later start fails.
  async retryStops() {
    for (const [id, slot] of this.#slots) {
      if (slot.state !== "stopping") continue;
      try { await this.pause(id); } catch { /* keep the slot until recovery */ }
    }
  }

  async pauseAll(failures: unknown[]) {
    for (const id of this.#slots.keys()) {
      try { await this.pause(id); }
      catch (error) { failures.push(error); }
    }
  }

  replacements(accounts: readonly AlipayAccountSnapshot[], paymentChanged: boolean) {
    const stop = new Set<string>();
    const start: AlipayAccountSnapshot[] = [];
    for (const [id, slot] of this.#slots) if (slot.state !== "paused") stop.add(id);
    for (const account of accounts) {
      // A disabled account can still own orders issued before the pause.
      if (!isProductionProvider(account.provider) || account.environment !== "PRODUCTION" || !account.providerAccountKey) continue;
      const current = this.get(account.id);
      if (!paymentChanged && current?.account.revision === account.revision && !this.#changes.has(account.id)) {
        stop.delete(account.id);
      } else if (!this.#changes.has(account.id)) start.push(account);
    }
    return { stop, start };
  }

  async install(account: AlipayAccountSnapshot, scheduler: LedgerIngestScheduler, clock: () => number) {
    const id = account.id;
    const slot = this.#slots.get(id);
    if (slot && slot.state !== "paused") throw new Error("prior account worker has not drained");
    this.#slots.set(id, { state: "active", worker: { account, scheduler, manualScanner: new LedgerManualScanner(clock) } });
    try { scheduler.start(); }
    catch (error) {
      try { await this.pause(id); }
      catch (stopError) { throw new AggregateError([error, stopError], "account startup and cleanup failed"); }
      throw error;
    }
  }

  discardPaused() {
    for (const [id, slot] of this.#slots) {
      if (slot.state === "paused" && !this.#changes.has(id)) this.#slots.delete(id);
    }
  }
}
