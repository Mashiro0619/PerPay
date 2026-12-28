import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, join, resolve, sep } from "node:path";
import { OrderService } from "../src/orders/service.ts";
import { SiteStore } from "../src/sites/store.ts";
import { createConfiguredHttpServices } from "./http-fixture.ts";

export async function createSitePaymentFixture() {
  const directory = mkdtempSync(join(tmpdir(), "perpay-site-orders-"));
  const services = await createConfiguredHttpServices({ directory, apiSecret: null, collectionCodePayload: "https://qr.alipay.com/site-orders" });
  const snapshot = services.settings.instanceSnapshot();
  const sites = new SiteStore(services.database, services.config.masterKey);
  let now = Date.now();
  const orders = new OrderService(services.database, () => services.settings.instanceSnapshot(), () => now, sites, undefined, { accounts: () => services.accountStore.snapshots() });
  const createSite = (name: string) => sites.create({ operation_id: randomUUID(), configuration: { name, accepting_orders: true, notifications_enabled: false, notification_origin: null, return_origin: null, policy: sites.defaults().policy } }, { actorId: "admin" });
  return {
    ...services, sites, orders, createSite, snapshot, now: () => now, setNow: (value: number) => { now = value; },
    close() {
      services.database.close();
      const target = resolve(directory);
      assert.ok(target.startsWith(resolve(tmpdir()) + sep) && basename(target).startsWith("perpay-site-orders-"));
      rmSync(target, { recursive: true });
    },
  };
}

export function checkoutHttpServices(f: Awaited<ReturnType<typeof createSitePaymentFixture>>) {
  const healthy = () => ({
    enabled: true,
    state: "healthy" as const,
    inFlight: false,
    lastAttemptAt: f.now(),
    lastSuccessAt: f.now(),
    lastErrorCode: null,
    consecutiveFailures: 0,
    paymentRevision: f.settings.instanceSnapshot().paymentRevision,
  });
  return {
    ...f,
    startedAt: new Date(),
    clock: f.now,
    runtimeStatus: () => ({
      configured: true,
      transitioning: false,
      paymentRevision: f.settings.instanceSnapshot().paymentRevision,
      activeProviderAccountKey: f.settings.instanceSnapshot().activeProviderAccountKey,
      scanIntervalMilliseconds: 60_000,
      maximumSuccessAgeMilliseconds: 120_000,
    }),
    ledgerHealth: healthy,
    accountHealth: () => ({
      state: "healthy" as const,
      lastSuccessAt: f.now(),
      lastErrorCode: null,
      collectionReady: true,
    }),
    reconciliationHealth: () => ({
      ...healthy(),
      pendingOrders: 1,
      continuationPending: false,
    }),
  };
}
