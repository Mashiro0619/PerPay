import { randomUUID } from "node:crypto";
import { OrderService } from "../src/orders/service.ts";
import { configuredHttpScenario } from "./http-fixture.ts";

const siteScenario = configuredHttpScenario({
  apiSecret: null,
  collectionCodePayload: "https://qr.alipay.com/site-orders",
});

export async function createSitePaymentFixture() {
  const { services, close } = await siteScenario();
  try {
    const { sites, settings, database, accountStore } = services;
    let now = Date.now();
    const orders = new OrderService(
      database, () => settings.instanceSnapshot(), () => now, sites, undefined,
      { accounts: () => accountStore.snapshots() },
    );
    const createSite = (name: string) => sites.create({
      operation_id: randomUUID(),
      configuration: {
        name,
        accepting_orders: true,
        notifications_enabled: false,
        notification_origin: null,
        return_origin: null,
        policy: sites.defaults().policy,
      },
    }, { actorId: "admin" });
    return {
      ...services, orders, createSite, close,
      snapshot: settings.instanceSnapshot(),
      now: () => now,
      setNow: (value: number) => { now = value; },
    };
  } catch (error) {
    close();
    throw error;
  }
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
