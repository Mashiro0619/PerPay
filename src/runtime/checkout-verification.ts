import { randomUUID } from "node:crypto";
import type { LedgerIngestScheduler } from "../ledger/scheduler.ts";
import type { CheckoutVerification } from "../shared/checkout-verification.ts";

const RETENTION_MS = 300_000;
const COOLDOWN_MS = 5_000;
const MAX_ENTRIES = 256;

interface Progress {
  readonly requestedAt: number;
  readonly value: CheckoutVerification;
}

interface Active extends Progress {
  readonly scheduler: Pick<LedgerIngestScheduler, "trigger" | "health" | "nextRunAt" | "waitForNextScan">;
}

/** Bounded, ephemeral, order-scoped progress. Never used as payment evidence. */
export class CheckoutVerifier {
  readonly #entries = new Map<string, Active | (Progress & { finishedAt: number })>();
  readonly #clock: () => number;

  constructor(clock: () => number = Date.now) {
    this.#clock = clock;
  }

  get(orderId: string): CheckoutVerification | undefined {
    const entry = this.#entries.get(orderId);
    if (!entry) return undefined;
    if ("finishedAt" in entry && this.#clock() - entry.finishedAt > RETENTION_MS) {
      this.#entries.delete(orderId);
      return undefined;
    }
    const value = { ...entry.value };
    if ("scheduler" in entry && value.state === "WAITING") {
      if (entry.scheduler.health().inFlight) value.state = "SCANNING";
      const next = entry.scheduler.nextRunAt();
      if (next != null) value.retry_after_seconds = Math.max(1, Math.ceil((next - this.#clock()) / 1000));
    }
    return value;
  }

  request(
    orderId: string,
    scheduler: Active["scheduler"],
    reconcile: () => Promise<void>,
    stillCurrent: () => boolean,
  ): CheckoutVerification {
    const existing = this.#entries.get(orderId);
    if (existing && ("scheduler" in existing || this.#clock() - existing.requestedAt < COOLDOWN_MS)) {
      return this.get(orderId)!;
    }

    // Only finished results can expire or make room for a new order.
    const now = this.#clock();
    let oldest: string | undefined;
    let earliest = Infinity;
    for (const [id, entry] of this.#entries) {
      if (!("finishedAt" in entry)) continue;
      if (now - entry.finishedAt > RETENTION_MS) {
        this.#entries.delete(id);
      } else if (entry.finishedAt < earliest) {
        oldest = id;
        earliest = entry.finishedAt;
      }
    }
    if (!existing && this.#entries.size >= MAX_ENTRIES) {
      if (oldest === undefined) throw new Error("checkout verification capacity exceeded");
      this.#entries.delete(oldest);
    }

    // The scan must cover admission, even if the clock advanced while making room.
    const requested = new Date(this.#clock());
    const entry: Active = {
      scheduler,
      requestedAt: requested.getTime(),
      value: {
        id: randomUUID(),
        state: "WAITING",
        requested_at: requested.toISOString(),
        retry_after_seconds: 1,
      },
    };
    this.#entries.set(orderId, entry);
    void this.#run(orderId, entry, reconcile, stillCurrent);
    return this.get(orderId)!;
  }

  async #run(
    orderId: string,
    { value, scheduler, requestedAt }: Active,
    reconcile: () => Promise<void>,
    stillCurrent: () => boolean,
  ): Promise<void> {
    try {
      if (!stillCurrent()) throw new Error("runtime changed");
      let result = await scheduler.trigger("checkout_check");
      for (;;) {
        if (!stillCurrent()) throw new Error("runtime changed");
        if (result.status === "FAILED") throw new Error("scan failed");
        if (result.normalWindowEnd !== undefined) {
          value.covered_until = new Date(result.normalWindowEnd).toISOString();
          if (result.normalWindowEnd >= requestedAt) break;
        }
        // A scan can succeed before the safety lag reaches the buyer's click.
        // Join the account's pending scan instead of creating a timer per order.
        result = await scheduler.waitForNextScan();
      }
      value.state = "RECONCILING";
      await reconcile();
      if (!stillCurrent()) throw new Error("runtime changed");
      value.state = "COMPLETED";
    } catch {
      value.state = "FAILED";
    } finally {
      value.retry_after_seconds = 0;
      this.#entries.set(orderId, { value, requestedAt, finishedAt: this.#clock() });
    }
  }
}
