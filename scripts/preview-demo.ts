// SPDX-License-Identifier: MIT
// Disposable documentation data; never imports main.ts or starts external workers.
import assert from "node:assert/strict";
import { createHash, generateKeyPairSync, randomBytes, randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { serve, type HttpBindings } from "@hono/node-server";
import { Hono } from "hono";

import { loadConfig } from "../src/config.ts";
import { AppDatabase } from "../src/database/database.ts";
import { IdentityService } from "../src/identity/service.ts";
import { RuntimeSettingsService, RuntimeSettingsStore } from "../src/settings/index.ts";
import { OrderService } from "../src/orders/service.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import { LedgerStore } from "../src/ledger/store.ts";
import { ReconciliationStore } from "../src/reconciliation/store.ts";
import { WebhookStore, type CompleteWebhookAttemptInput } from "../src/notifications/store.ts";
import { SiteWebhookProcessor } from "../src/notifications/site-processor.ts";
import { assessWebhookAck } from "../src/notifications/model.ts";
import { createApp, type AppDependencies } from "../src/http/app.ts";
import { SettingsError } from "../src/settings/store.ts";
import { systemAnalytics } from "../src/http/system-analytics.ts";
import { CollectionCodeSvgCache } from "../src/http/web/collection-code.ts";
import { OfficialUpdateChecker } from "../src/update/checker.ts";
import { ActivityRecorder } from "../src/audit/activity.ts";
import { createAsyncBackupHealthProvider } from "../src/backup/health.ts";
import { createApplicationHost } from "../src/maintenance/host.ts";
import { createAuditContext, runWithAuditContext } from "../src/audit/context.ts";
import { appendAuditEvent } from "../src/database/identity-store.ts";
import { APP_VERSION, DATABASE_COMPATIBILITY } from "../src/version.ts";
import type { SiteSnapshot } from "../src/sites/model.ts";
import { seedFinancialScenarios } from "./preview-financial-scenarios.ts";
import { seedNotificationScenarios } from "./preview-notification-scenarios.ts";
import { seedCurrentLedgerSourceCopies, seedHistoricalLedgerSource } from "./preview-ledger-scenarios.ts";
import { previewDescription, previewLedgerNumber, previewOrderNumber, previewPayer, previewProductName, previewTradeNumber } from "./preview-identities.ts";

export const DEMO_QR_TEXT = "PerPay documentation demo - NOT A PAYMENT CODE";
const NATIVE_ACK = JSON.stringify({ ack: true });
const DAY = 86_400_000;
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const HISTORY_DAYS = 90;
const PRODUCTS = [
  ["笔记软件月度订阅", 1900],
  ["简约图标素材包 · 商用授权", 2900],
  ["笔记软件年度订阅", 9900],
  ["笔记软件季度订阅", 4900],
  ["月度会员", 3900],
  ["桌面软件永久授权", 12900],
  ["年度会员", 19900],
  ["插画素材扩展包 · 商用授权", 5900],
] as const;
const PRODUCT_MIX = [0, 1, 1, 2, 3, 3, 4, 4, 5, 6, 7, 7];
const WEEKDAY_VOLUME = [0.84, 1.03, 1.08, 1.01, 1.13, 1.18, 0.92];
const sample = (day: number, key: string) => createHash("sha256").update("perpay-preview-history:" + day + ":" + key)
  .digest().readUInt32BE(0) / 0x1_0000_0000;
const beijing = (time: number) => new Date(time + 8 * 3_600_000).toISOString().slice(0, 19).replace("T", " ");

export async function createPreviewDemo(options: { port?: number; now?: number; clock?: () => number; interactive?: boolean; updateChecker?: Pick<OfficialUpdateChecker, "check"> } = {}) {
  const port = options.port ?? 6192;
  if (!Number.isInteger(port) || port < 1024 || port > 65535) throw new Error("演示端口必须在 1024–65535 之间。");
  const capturedAt = options.now ?? Date.now();
  if (!Number.isSafeInteger(capturedAt) || capturedAt < Date.UTC(2020, 0, 1)) throw new Error("演示日期无效。");
  const origin = "http://127.0.0.1:" + port;
  const temporaryRoot = realpathSync(tmpdir());
  const directory = mkdtempSync(join(temporaryRoot, "perpay-preview-"));
  let database: AppDatabase | undefined;
  let activity: ActivityRecorder | undefined;
  let host: Awaited<ReturnType<typeof createApplicationHost>> | undefined;
  let disposal: Promise<void> | undefined;
  const dispose = () => {
    disposal ??= (async () => {
      if (host) await host.close();
      else {
        activity?.stop();
        database?.close();
      }
      // Only remove the exact private directory allocated above, never a supplied data path.
      const target = realpathSync(directory);
      assert.equal(dirname(target), temporaryRoot);
      assert.ok(basename(target).startsWith("perpay-preview-"));
      rmSync(target, { recursive: true, force: true });
    })();
    return disposal;
  };
  try {
    // Deliberately do not merge process.env: production paths and secrets must not leak in.
    const config = loadConfig({
      PERPAY_MASTER_KEY: randomBytes(32).toString("hex"),
      PERPAY_DATA_DIR: join(directory, "data"),
      PERPAY_BACKUP_DIR: join(directory, "backups"),
      PERPAY_PUBLIC_URL: origin,
      PERPAY_SETUP_TOKEN_ENABLED: "false",
    });
    const db = await AppDatabase.open(config.databasePath, { masterKey: config.masterKey });
    database = db;
    let liveStarted: number | null = null;
    // Normal previews share the wall clock used by administrator settings writes.
    // Explicit fixture dates keep their reproducible timeline after seeding.
    const liveNow = () => options.clock?.() ?? (options.now === undefined ? Date.now()
      : capturedAt + (liveStarted === null ? 0 : Math.floor(performance.now() - liveStarted)));
    const identity = new IdentityService(db, liveNow);
    await identity.initialize();
    // Fixed only for this loopback-only, disposable demo; never used by main.ts.
    const password = "123456";
    await identity.setupAdmin(password);
    const settingsStore = new RuntimeSettingsStore(db, config.masterKey);
    const settings = new RuntimeSettingsService({ store: settingsStore, verifyProviderApplicationKey: async () => {
      throw new SettingsError("provider_application_key_verification_failed", "本地演示未连接支付宝，无法检查连接或启用密钥。 当前密钥未更换。");
    } });
    settings.initialize();
    const historicalLedger = seedHistoricalLedgerSource(new LedgerStore(db), capturedAt);
    const audit = { actorId: "admin", requestId: "DEMO_SETUP_REQUEST", remoteAddressHash: "0".repeat(64) };
    const application = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const platform = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const accounts = settings.accountService()!;
    // The local schema accepts explicit DEMO application IDs. Fresh temporary
    // keys and offline services keep these source identities inside this fixture.
    const account = await accounts.create({
      name: "示例收款账号", enabled: true,
      code_payload: "https://qr.alipay.com/DEMO_NOT_A_PAYMENT_CODE",
      environment: "PRODUCTION", app_id: "DEMO_APP_01",
      private_key: application.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      platform_public_key: platform.publicKey.export({ format: "pem", type: "spki" }).toString(),
    }, audit);
    // These two sources deliberately represent one account before and after an
    // application change, so its duplicate-source examples keep one identity.
    db.write(connection => connection.prepare("INSERT INTO alipay_account_generations (provider_account_key,account_id,created_at) VALUES (?,?,?)").run("preview-historical", account.id, capturedAt - 27 * DAY));
    const midnight = Math.floor((capturedAt + 8 * 3_600_000) / DAY) * DAY - 8 * 3_600_000;
    const historyStart = midnight - (HISTORY_DAYS - 1) * DAY;
    let now = historyStart;
    // Rebase only the empty, newly migrated order clock before creating any financial facts.
    db.write(connection => {
      assert.equal(Number(connection.prepare("SELECT COUNT(*) AS n FROM payment_orders").get()?.n), 0);
      const trigger = connection.prepare("SELECT sql FROM sqlite_master WHERE name = 'order_clock_no_decrease'").get()?.sql;
      assert.equal(typeof trigger, "string");
      connection.exec("DROP TRIGGER order_clock_no_decrease");
      connection.prepare("UPDATE order_clock SET last_now_ms = ? WHERE singleton_key = 1").run(now);
      connection.exec(trigger as string);
    });
    const sites = settingsStore.siteStore()!;
    function createSite(name: string, options: {
      notifications?: boolean; credentials?: boolean; acceptingOrders?: boolean;
      pendingOrderLimit?: number; origin?: string | null;
    } = {}) {
      const policy = sites.defaults().policy;
      const site = sites.create({ operation_id: randomUUID(), configuration: {
        name, accepting_orders: options.acceptingOrders ?? true, notifications_enabled: false,
        collection: { mode: "FIXED", accounts: [{ account_id: account.id, weight: 1 }] },
        notification_origin: options.origin === undefined ? "https://shop.example.com" : options.origin,
        return_origin: options.origin === undefined ? "https://shop.example.com" : options.origin,
        policy: { ...policy, orders: { ...policy.orders, order_ttl_seconds: 1800,
          pending_order_limit: options.pendingOrderLimit ?? null }, display: { ...policy.display, checkout_name: name },
          notification_delivery: { ...policy.notification_delivery, retry_base_seconds: 1200, retry_maximum_seconds: 1200 } },
      } }, audit, now);
      if (options.credentials === false) return site;
      const api = sites.rotateSecret(site.clientId, "api_secret", site.revision, audit, now);
      if (options.notifications === false) return api.site;
      const webhook = sites.rotateSecret(site.clientId, "webhook_secret", api.site.revision, audit, now);
      return sites.update(site.clientId, { revision: webhook.site.revision,
        configuration: { ...webhook.site.configuration, notifications_enabled: true } }, audit, now);
    }
    const demoSites = [createSite("示例网站 A"), createSite("示例网站 B")];
    const financialSite = createSite("示例网站·财务场景", { origin: "https://finance.example.com" });
    const notificationSite = createSite("示例网站·通知场景", { origin: "https://callbacks.example.com" });
    const pausedSite = createSite("示例网站·已暂停", { origin: "https://archive.example.com" });
    const unconfiguredSite = createSite("示例网站·待配置", { credentials: false, acceptingOrders: false, origin: null });
    const noNotificationSite = createSite("示例网站·无通知", { notifications: false, origin: null });
    const limitedSite = createSite("示例网站·容量限制", { pendingOrderLimit: 2 });
    assert.ok(account.provider_account_key);
    const providerAccountKey = account.provider_account_key;
    let sequence = 0;
    let ledgerSequence = 0;
    function orderScenarios(database: Pick<AppDatabase, "read" | "write" | "instanceId">) {
      const orders = new OrderService(database, () => settings.instanceSnapshot(), () => liveStarted === null ? now : liveNow(), sites, undefined, {
        accounts: () => accounts.store().snapshots(), available: () => true,
      });
      const ledger = new LedgerStore(database);
      const reconciliation = new ReconciliationStore(database);
      const webhooks = new WebhookStore(database);
      function credit(cents: number, product: string) {
        const n = ++ledgerSequence;
        const occurredAt = beijing(now);
        const amount = (cents / 100).toFixed(2);
        const id = previewLedgerNumber(now, n, 10);
        const tradeNumber = previewTradeNumber(now, n, 10);
        const payer = previewPayer(n);
        const run = ledger.startIngestRun({ providerAccountKey, start: beijing(now - MINUTE), end: beijing(now + 1000 + n), pageSize: 1, now });
        const result = ledger.recordPage({
          ingestRunId: run.ingestRunId,
          page: { pageNo: 1, pageSize: 1, totalSize: 1, hasMore: false, details: [{
            raw: { account_log_id: id, amount, direction: "CREDIT", occurred_at: occurredAt,
              alipay_order_no: tradeNumber, other_account: payer, trans_memo: product, synthetic: true },
            accountLogId: id, occurredAt, amount, direction: "CREDIT",
            alipayOrderNo: tradeNumber,
            merchantOrderNo: null, transMemo: product, otherAccount: payer,
          }] },
          // Synthetic evidence, not a provider response or a real signature verification.
          evidence: { httpStatus: 200, headers: { "alipay-request-id": id }, body: JSON.stringify({ id, amount, occurredAt, synthetic: true }), traceId: id, signatureVerified: true },
          now: now + 1,
        });
        const entry = result.normalized[0];
        assert.ok(entry?.kind === "created");
        return entry.entry;
      }
      function deliver(clientId: string, outcome: CompleteWebhookAttemptInput["outcome"] = "ACKNOWLEDGED", maximumAttempts = 5, expectedOrderId?: string) {
        const claim = webhooks.claimNext({ clientId, siteRevision: sites.get(clientId)!.revision, now, leaseMilliseconds: 30_000, maximumAttempts });
        if (!claim) return false;
        if (expectedOrderId !== undefined) assert.equal(claim.event.orderId, expectedOrderId, "Demo notification must belong to the intended order");
        const body = Buffer.from(outcome === "ACKNOWLEDGED" ? NATIVE_ACK : JSON.stringify({ error: "synthetic_receiver_failure" }));
        const httpStatus = outcome === "ACKNOWLEDGED" ? 200 : outcome === "PERMANENT_FAILURE" ? 410 : 503;
        const ack = assessWebhookAck({ status: httpStatus, contentType: "application/json", contentEncoding: null,
          body, eventId: claim.event.eventId, deliveryId: claim.delivery.deliveryId });
        assert.equal(ack.acknowledged, outcome === "ACKNOWLEDGED");
        webhooks.completeAttempt({
          deliveryId: claim.delivery.deliveryId, attemptId: claim.attempt.attemptId, leaseToken: claim.attempt.leaseToken,
          outcome, now: now + 120, maximumAttempts, retryBaseMilliseconds: 20 * MINUTE, retryMaximumMilliseconds: 20 * MINUTE,
          resolvedAddressesFingerprint: "b".repeat(64), connectedAddress: "203.0.113.10",
          httpStatus, responseBytes: body.byteLength,
          responseFingerprint: createHash("sha256").update(body).digest("hex"),
          ackCode: ack.code,
          errorCode: ack.acknowledged ? null : ack.code,
        });
        return true;
      }
      function create(productIndex: number, status: "paid" | "closed" | "expired" | "open" = "paid", notify = true, deliveryOutcome: CompleteWebhookAttemptInput["outcome"] = "ACKNOWLEDGED", options: {
        site?: SiteSnapshot; productName?: string; amountCents?: number; note?: string; returnUrl?: boolean;
      } = {}) {
        const [defaultProduct, defaultAmount] = PRODUCTS[productIndex % PRODUCTS.length]!;
        const product = previewProductName(options.productName ?? defaultProduct);
        const amount = options.amountCents ?? defaultAmount;
        const site = options.site ?? demoSites[sequence % demoSites.length]!;
        const siteOrders = orders.forSite(site.clientId);
        const order = siteOrders.create(createOrderRequestSchema.parse({
          idempotency_key: "DEMO_ORDER_REQUEST_" + ++sequence,
          merchant_order_no: previewOrderNumber(now, sequence, 10),
          product_name: product, amount_cents: amount, note: previewDescription(options.note ?? "数字商品，授权及下载入口通过订单页提供。"),
          ...(notify ? { notify_url: site.configuration.notification_origin + "/api/payments/perpay" } : {}),
          ...(options.returnUrl ? { return_url: site.configuration.return_origin + "/orders/complete" } : {}),
        })).order;
        if (status === "paid") {
          now += 35_000 + (sequence % 5) * 12_000;
          const entry = credit(order.payableAmountCents, product);
          assert.equal(reconciliation.reconcileEntry(entry.ledgerEntryId, now + 2500).kind, "auto_settled");
          now += 3000;
          deliver(site.clientId, deliveryOutcome, deliveryOutcome === "PERMANENT_FAILURE" ? 1 : 5, notify ? order.orderId : undefined);
        } else if (status === "closed") {
          now += 8000;
          siteOrders.close(order.orderId);
        }
        return { ...order, apiClientId: site.clientId };
      }
      return { orders, ledger, reconciliation, webhooks, create, deliver };
    }
    const { orders, ledger, reconciliation, webhooks, create, deliver } = orderScenarios(db);
    orders.initialize();
    const setNow = (time: number) => {
      assert.ok(Number.isSafeInteger(time) && time >= now && time <= capturedAt, "Demo scenarios must advance within the captured timeline");
      now = time;
    };
    const assertIntegrity = (stage: string) => {
      const integrity = db.integrityCheck();
      assert.ok(integrity.ok, "Demo integrity after " + stage + ": " + JSON.stringify(integrity));
    };
    assertIntegrity("website setup");

    // Generate synthetic order/payment events through the domain services. The daily basket
    // varies deterministically by date, weekday, product mix and a gentle trend.
    // Morning history leaves expired unpaid slots clear before afternoon cases.
    // Leave two hours for the live cases and two minutes to finish the last historical order.
    const historyCutoff = capturedAt - 2 * HOUR - 2 * MINUTE;
    let nextDay = historyStart;
    function seedMorning(day: number, until: number) {
      const d = (day - historyStart) / DAY;
      const weekday = new Date(day + 8 * HOUR).getUTCDay();
      const growth = 11 + 7 * d / (HISTORY_DAYS - 1);
      const count = Math.max(6, Math.round(growth * WEEKDAY_VOLUME[weekday]! + (sample(day, "volume") - 0.5) * 7));
      const start = day + 7 * HOUR + Math.floor(sample(day, "opening") * 30 * MINUTE);
      const span = 4 * HOUR;
      db.write(connection => {
        // Only the generated morning orders share a commit. A failed store call
        // invalidates the whole batch, even if an intermediate caller catches it.
        let writing = false;
        const history = orderScenarios({
          read: db.read.bind(db),
          instanceId: () => db.instanceId(),
          write(operation) {
            assert.ok(!writing && db.read(active => active === connection && active.isTransaction));
            writing = true;
            const result = operation(connection);
            assert.ok(!result || typeof result !== "object" || !("then" in result));
            writing = false;
            return result;
          },
        });
        for (let i = 0; i < count; i++) {
          const at = Math.floor(start + span * (i + 0.15 + sample(day, "time:" + i) * 0.7) / count);
          if (at > historyCutoff) break;
          const outcome = sample(day, "status:" + i);
          const product = PRODUCT_MIX[Math.floor(sample(day, "product:" + i) * PRODUCT_MIX.length)]!;
          setNow(at);
          const status = outcome < 0.06 ? "closed" : outcome < 0.13 ? "expired" : "paid";
          history.create(product, status, sample(day, "notify:" + i) >= 0.08);
          assert.ok(now <= until, "Historical order processing must finish before the next scenario");
        }
        assert.ok(!writing);
      });
    }
    const advanceTo = (time: number) => {
      while (nextDay <= midnight && nextDay + 7 * HOUR < time) {
        seedMorning(nextDay, time);
        nextDay += DAY;
      }
      setNow(time);
    };
    const scheduleCases = (firstDay: number) => {
      let index = 0;
      return (_key: string) => {
        const day = firstDay + Math.floor(index / 2) * DAY;
        const hour = index++ % 2 === 0 ? 14 : 18;
        advanceTo(day + hour * HOUR);
      };
    };
    const scheduleFinancial = scheduleCases(midnight - 28 * DAY);
    const financial = seedFinancialScenarios({ database: db, orders, ledger, reconciliation, site: financialSite, audit,
      providerAccountKey, getNow: () => now, setNow, beforeScenario: key => {
        // Keep callback evidence on the same dates as the financial events.
        while (deliver(financialSite.clientId)) now += 250;
        scheduleFinancial(key);
      } });
    assertIntegrity("financial scenarios");
    assert.ok(now < midnight - 20 * DAY, "Financial scenarios exceeded their reserved dates");
    // Settle simulated callbacks for every financial event, including reversals and disputes.
    while (deliver(financialSite.clientId)) now += 250;

    const lifecycle: Record<string, string> = {};
    const notifications = seedNotificationScenarios({ orders, ledger, reconciliation, webhooks, sites, site: notificationSite,
      providerAccountKey, audit, getNow: () => now, setNow, capturedAt, beforeScenario: scheduleCases(midnight - 19 * DAY) });
    assertIntegrity("notification histories");
    assert.ok(now < midnight - 10 * DAY, "Notification scenarios exceeded their reserved dates");

    advanceTo(midnight - 9 * DAY + 14 * HOUR);
    lifecycle.pausedSiteHistory = create(4, "paid", true, "ACKNOWLEDGED", {
      site: pausedSite, productName: "字体素材月度授权",
    }).orderId;
    const demoAdminUa = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36";
    const pausedSiteScope = createAuditContext({ actorType: "ADMIN", actorId: audit.actorId, sourceAddress: "203.0.113.16", userAgent: demoAdminUa });
    const pausedSiteUpdatedAt = now;
    runWithAuditContext(pausedSiteScope, () => {
      sites.update(pausedSite.clientId, { revision: pausedSite.revision,
        configuration: { ...pausedSite.configuration, accepting_orders: false } }, audit, now);
    });
    advanceTo(midnight - 8 * DAY + 14 * HOUR);
    lifecycle.notificationsDisabled = create(5, "paid", false, "ACKNOWLEDGED", {
      site: noNotificationSite, productName: "知识管理手册 · 电子书合辑",
    }).orderId;
    advanceTo(midnight - 7 * DAY + 14 * HOUR);
    lifecycle.noNotificationRequested = create(2, "paid", false, "ACKNOWLEDGED").orderId;
    advanceTo(midnight - 5 * DAY + 14 * HOUR);
    lifecycle.largeAmount = create(6, "paid", true, "ACKNOWLEDGED", {
      productName: "团队协作年度订阅（10 人）", amountCents: 99_900,
    }).orderId;
    advanceTo(midnight - 4 * DAY + 14 * HOUR);
    lifecycle.smallAmount = create(0, "paid", true, "ACKNOWLEDGED", {
      productName: "笔记软件试用", amountCents: 1,
    }).orderId;
    advanceTo(midnight - 3 * DAY + 14 * HOUR);
    const failed = create(4, "paid", true, "PERMANENT_FAILURE");
    lifecycle.notificationFailed = failed.orderId;
    // Keep a small set of recent terminal checkouts inside the normal public
    // observation window; older cases remain available in administrator history.
    advanceTo(capturedAt - 98 * MINUTE);
    lifecycle.expired = create(2, "expired", true, "ACKNOWLEDGED", { returnUrl: true }).orderId;
    setNow(capturedAt - 28 * MINUTE);
    lifecycle.expiringSoon = create(3, "open", true, "ACKNOWLEDGED").orderId;
    setNow(capturedAt - 20 * MINUTE);
    lifecycle.closed = create(1, "closed", true, "ACKNOWLEDGED").orderId;
    setNow(capturedAt - 16 * MINUTE);
    const disputed = create(1, "paid", true, "ACKNOWLEDGED", { returnUrl: true });
    const disputedMatch = reconciliation.paymentMatchDetailsForOrder(disputed.orderId)
      .find(item => item.paymentMatch.status === "SETTLED")?.paymentMatch;
    assert.ok(disputedMatch);
    now += 1000;
    const reverseScope = createAuditContext({ actorType: "ADMIN", actorId: audit.actorId, sourceAddress: "203.0.113.16", userAgent: demoAdminUa });
    const reverseAt = now;
    runWithAuditContext(reverseScope, () => {
      reconciliation.reverseSettlement({ financialOperationId: randomUUID(), expectedClientId: disputed.apiClientId,
        paymentMatchId: disputedMatch.paymentMatchId, actorId: audit.actorId,
        reason: previewDescription("付款凭证与订单归属不一致，先撤销原收款关联，待核对付款人后重新确认。"), now });
    });
    while (deliver(disputed.apiClientId)) now += 250;
    lifecycle.disputed = disputed.orderId;
    setNow(capturedAt - 10 * MINUTE);
    const retry = create(7, "paid", true, "RETRYABLE_FAILURE");
    lifecycle.notificationRetry = retry.orderId;
    setNow(capturedAt - 8 * MINUTE);
    const checkout = create(0, "open", true, "ACKNOWLEDGED", {
      returnUrl: true,
    });
    lifecycle.open = checkout.orderId;
    setNow(capturedAt - 7 * MINUTE);
    lifecycle.limitedFirst = create(1, "open", true, "ACKNOWLEDGED", {
      site: limitedSite, productName: "便携数码收纳包", note: "深灰色；请在订单页确认收件信息。",
    }).orderId;
    setNow(capturedAt - 6 * MINUTE);
    lifecycle.limitedSecond = create(2, "open", true, "ACKNOWLEDGED", {
      site: limitedSite, productName: "铝合金笔记本支架", note: "银色；与其他商品一同发出。",
    }).orderId;
    setNow(capturedAt - 5 * MINUTE);
    lifecycle.longDescription = create(3, "open", true, "ACKNOWLEDGED", {
      productName: "团队协作扩展包（含日历同步、项目模板、跨时区协作与自动提醒） / Example Team Productivity Pack",
      note: "交付范围：团队日历同步、项目模板与自动提醒扩展。授权适用于当前工作区的现有成员，新成员可由管理员分配访问权限。"
        + "资料迁移按创建时间保留原文件夹结构，重复文件由管理员确认后再合并。若购买前已有有效订阅，新增权益从当前订阅结束后开始计算。"
        + "工作区名称与账单联系人可以在设置页更新，变更不会影响已创建的项目或成员权限。导入前请保留原始资料副本，大型附件可分批上传。"
        + "发票抬头与邮箱可在订单页补充，请保留订单号用于售后查询。Productivity Pack includes calendar sync, project templates and team reminders.",
      returnUrl: true,
    }).orderId;
    setNow(capturedAt - 2 * MINUTE);
    const featured = create(5, "paid", true, "ACKNOWLEDGED", {
      site: demoSites[0]!,
      note: "授权可用于两台个人设备；付款后请在订单页下载 Windows 或 macOS 安装包。", returnUrl: true,
    });
    lifecycle.fullEvidence = featured.orderId;
    setNow(capturedAt - 5000);
    notifications.finalize();
    const ledgerQueries = seedCurrentLedgerSourceCopies(ledger, providerAccountKey, historicalLedger, now);
    setNow(capturedAt);
    assert.ok(nextDay + 7 * HOUR > historyCutoff, "All scheduled history must be seeded");
    // Exercise the real expiry path, including the lifecycle.expired order.
    for (const orderId of Object.values(lifecycle)) orders.adminGet(orderId);
    const stats = systemAnalytics(db, 30, now);
    assert.ok(stats.orders.created > 400);
    assert.ok(stats.pending.orders >= 4);
    assertIntegrity("all scenarios");
    const scenarios = { lifecycle, financial, ledger: ledgerQueries, notifications: { orders: notifications.orders, deliveries: notifications.deliveries },
      sites: { store: demoSites[0]!.clientId, subscriptions: demoSites[1]!.clientId,
        financial: financialSite.clientId, notifications: notificationSite.clientId, paused: pausedSite.clientId,
        unconfigured: unconfiguredSite.clientId, no_notifications: noNotificationSite.clientId, limited: limitedSite.clientId } };

    liveStarted = performance.now();
    activity = new ActivityRecorder({ database: db, clock: liveNow });
    const sampleMinute = Math.floor((capturedAt - 3 * MINUTE) / MINUTE) * MINUTE;
    for (const [offset, count, durationMs] of [[10_000, 17, 320], [35_000, 1, 40]] as const) {
      activity.record({ action: "http.request", sourceType: "HTTP", actorType: "API_CLIENT", actorId: demoSites[0]!.clientId,
        siteId: demoSites[0]!.clientId, siteName: demoSites[0]!.configuration.name, sourceAddress: "203.0.113.12", userAgent: "PerPayDemo/1.0",
        httpMethod: "GET", route: "/api/v2/orders/:orderId", httpStatus: 200, aggregate: true, count, durationMs, occurredAt: sampleMinute + offset });
    }
    activity.record({ action: "http.request", sourceType: "HTTP", actorType: "ANONYMOUS", outcome: "FAILURE",
      sourceAddress: "198.51.100.28", userAgent: "PerPayDemo/1.0 curl/8.12.0", httpMethod: "GET", route: "/api/public/v1/checkouts/:token",
      httpStatus: 404, durationMs: 4, occurredAt: capturedAt - 4 * MINUTE, details: { error_code: "checkout_not_found" } });
    activity.record({ action: "http.request", sourceType: "HTTP", actorType: "ADMIN", actorId: "admin",
      activityId: pausedSiteScope.activityId, siteId: pausedSite.clientId, siteName: pausedSite.configuration.name,
      subjectType: "website", subjectId: pausedSite.clientId,
      sourceAddress: "203.0.113.16", userAgent: demoAdminUa,
      httpMethod: "PUT", route: "/api/admin/v1/sites/:clientId", httpStatus: 200, durationMs: 14, occurredAt: pausedSiteUpdatedAt,
      coreEventIds: pausedSiteScope.coreEventIds });
    activity.record({ action: "http.request", sourceType: "HTTP", actorType: "ADMIN", actorId: "admin",
      activityId: reverseScope.activityId, siteId: disputed.apiClientId, siteName: demoSites[0]!.configuration.name,
      subjectType: "payment_match", subjectId: disputedMatch.paymentMatchId,
      sourceAddress: "203.0.113.16", userAgent: demoAdminUa,
      httpMethod: "POST", route: "/api/admin/v1/reconciliation/matches/:paymentMatchId/reverse", httpStatus: 200, durationMs: 19, occurredAt: reverseAt,
      coreEventIds: reverseScope.coreEventIds });
    const scanScope = createAuditContext({ actorType: "ADMIN", actorId: "admin", sourceAddress: "203.0.113.16",
      userAgent: "PerPayDemo/1.0 Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0" });
    runWithAuditContext(scanScope, () => {
      db.write(connection => appendAuditEvent(connection, { actorType: "ADMIN", actorId: "admin",
        action: "ledger.manual_scan_requested", outcome: "SUCCESS", occurredAt: capturedAt - 2 * MINUTE - 1000,
        subjectType: "provider_account", subjectId: providerAccountKey, details: { reason: "documentation_preview", status: "ACCEPTED" } }));
    });
    activity.record({ action: "http.request", sourceType: "HTTP", actorType: "ADMIN", actorId: "admin",
      activityId: scanScope.activityId, subjectType: "provider_account", subjectId: providerAccountKey,
      sourceAddress: "203.0.113.16", userAgent: "PerPayDemo/1.0 Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/140.0.0.0",
      httpMethod: "POST", route: "/api/admin/v1/system/ledger/scan", httpStatus: 202, durationMs: 8, occurredAt: capturedAt - 2 * MINUTE - 1000,
      coreEventIds: scanScope.coreEventIds });
    activity.record({ action: "ledger.scan", sourceType: "BACKGROUND", actorType: "SYSTEM", actorId: "ledger.scan", durationMs: 840,
      subjectType: "provider_account", subjectId: providerAccountKey, occurredAt: capturedAt - 2 * MINUTE,
      details: { created_entries: 12, pages: 1, reason: "manual", status: "COMPLETED" } });
    activity.record({ action: "reconciliation.sweep", sourceType: "BACKGROUND", actorType: "SYSTEM", actorId: "reconciliation.sweep",
      aggregate: true, count: 6, durationMs: 18, occurredAt: capturedAt - 5 * MINUTE,
      details: { reason: "scheduled", processed_entries: 0, processed_orders: 0, auto_settled: 0, failures: 0 } });
    activity.record({ action: "webhook.delivery", sourceType: "BACKGROUND", actorType: "SYSTEM", outcome: "FAILURE", actorId: "webhook.delivery",
      siteId: notificationSite.clientId, siteName: notificationSite.configuration.name, occurredAt: capturedAt - MINUTE,
      durationMs: 2100, details: { error_code: "receiver_unavailable", attempt_number: 2, delivery_outcome: "RETRY", reason: "scheduled" } });
    activity.record({ action: "backup.cycle", sourceType: "MAINTENANCE", actorType: "SYSTEM", actorId: "backup", durationMs: 1800,
      occurredAt: capturedAt - 8 * HOUR, details: { schema_version: DATABASE_COMPATIBILITY.maximum, backup_size_bytes: 1_240_064,
        deleted_backups: 1, reason: "documentation_preview" } });
    activity.record({ action: "system.started", sourceType: "INTERNAL", actorType: "SYSTEM", occurredAt: capturedAt - 8 * DAY,
      details: { version: APP_VERSION, reason: "documentation_preview" } });
    // Synthetic maintenance evidence belongs only to this disposable demonstration database.
    runWithAuditContext(createAuditContext({ actorType: "SYSTEM", actorId: "maintenance" }), () => {
      db.write(connection => appendAuditEvent(connection, { actorType: "SYSTEM", actorId: "maintenance",
        action: "maintenance.publication_lock.clear", outcome: "SUCCESS", occurredAt: capturedAt - 30_000,
        subjectType: "instance", subjectId: db.instanceId(), details: { reason: "documentation_preview", command: "clear-stale-publication-lock" } }));
      activity!.record({ action: "maintenance.publication_lock.clear", sourceType: "MAINTENANCE", durationMs: 45,
        occurredAt: capturedAt - 30_000, details: { reason: "documentation_preview", exit_code: 0 } });
    });
    activity.flush();
    activity.stop();
    db.close();
    activity = undefined;
    database = undefined;

    // Seed once. Maintenance reopens these same files with fresh offline services.
    host = await createApplicationHost(config, async maintenance => {
      const currentDb = await AppDatabase.open(config.databasePath, { masterKey: config.masterKey });
      database = currentDb;
      let recorder: ActivityRecorder | undefined;
      try {
        maintenance.prepareDatabase(currentDb);
        const currentIdentity = new IdentityService(currentDb, liveNow);
        await currentIdentity.initialize();
        const currentSettingsStore = new RuntimeSettingsStore(currentDb, config.masterKey);
        const currentSettings = new RuntimeSettingsService({ store: currentSettingsStore, verifyProviderApplicationKey: async () => {
          throw new SettingsError("provider_application_key_verification_failed", "本地演示未连接支付宝，无法检查连接或启用密钥。 当前密钥未更换。");
        } });
        currentSettings.initialize();
        const currentSites = currentSettingsStore.siteStore()!;
        const currentAccounts = currentSettings.accountService()!;
        const simulatedTime = options.clock !== undefined || options.now !== undefined ? liveNow : undefined;
        const currentOrders = new OrderService(currentDb, () => currentSettings.instanceSnapshot(), simulatedTime, currentSites, undefined, {
          accounts: () => currentAccounts.store().snapshots(), available: () => true,
        });
        currentOrders.initialize();
        const currentLedger = new LedgerStore(currentDb);
        const currentReconciliation = new ReconciliationStore(currentDb, simulatedTime);
        const currentWebhooks = new WebhookStore(currentDb);
        const previewWebhooks = new SiteWebhookProcessor({
          sites: currentSites, webhooks: currentWebhooks, clock: liveNow,
          transport: () => ({ async post(request) {
            request.beforeSend?.();
            const body = Buffer.from(NATIVE_ACK);
            return { status: 200, contentType: "application/json", contentEncoding: null, body,
              responseFingerprint: createHash("sha256").update(body).digest("hex"),
              resolvedAddressesFingerprint: "0".repeat(64), connectedAddress: "192.0.2.1" };
          } }),
        });
        const currentActivity = new ActivityRecorder({ database: currentDb, clock: liveNow });
        recorder = currentActivity;
        activity = currentActivity;
        currentActivity.start();
        const pendingRetryTimers = new Set<NodeJS.Timeout>();
        const retryWebhookDelivery: AppDependencies["retryWebhookDelivery"] = options.interactive ? (input) => {
          const claimed = currentWebhooks.claimDeliveryForRetry({
            ...input,
            activeAllowedOrigin: null,
            now: liveNow(),
            leaseMilliseconds: 30_000,
            maximumAttempts: 12,
          });
          const site = currentSites.get(claimed.target.apiClientId);
          const policy = site?.configuration.policy.notification_delivery;
          const ackBody = Buffer.from(claimed.attempt.protocol && claimed.attempt.protocol !== "native" ? "success" : NATIVE_ACK);
          const timer = setTimeout(() => {
            pendingRetryTimers.delete(timer);
            try {
              const hash = (value: string | Uint8Array) => createHash("sha256").update(value).digest("hex");
              currentWebhooks.completeAttempt({
                deliveryId: claimed.delivery.deliveryId,
                attemptId: claimed.attempt.attemptId,
                leaseToken: claimed.attempt.leaseToken,
                outcome: "ACKNOWLEDGED",
                now: liveNow(),
                maximumAttempts: policy?.maximum_attempts ?? 12,
                retryBaseMilliseconds: (policy?.retry_base_seconds ?? 5) * 1000,
                retryMaximumMilliseconds: (policy?.retry_maximum_seconds ?? 3600) * 1000,
                resolvedAddressesFingerprint: hash("203.0.113.10"),
                connectedAddress: "203.0.113.10",
                httpStatus: 200,
                responseBytes: ackBody.byteLength,
                responseFingerprint: hash(ackBody),
                ackCode: "acknowledged",
                errorCode: null,
              });
            } catch {
              // Preview disposed or lease superseded.
            }
          }, 700);
          timer.unref();
          pendingRetryTimers.add(timer);
          return claimed.delivery;
        } : undefined;
        // Health is explicitly simulated; no scheduler, provider client or webhook transport runs.
        const healthy = () => ({ enabled: true, state: "healthy" as const, inFlight: false, lastAttemptAt: liveNow() - 3000, lastSuccessAt: liveNow() - 2000, lastErrorCode: null, consecutiveFailures: 0, paymentRevision: currentSettings.instanceSnapshot().paymentRevision });
        const currentBackupHealth = createAsyncBackupHealthProvider({
          backupDirectory: config.backupDir,
          dataDirectory: config.dataDir,
          masterKey: config.masterKey,
        });
        const dependencies: AppDependencies = {
          config, database: currentDb, activity: currentActivity, identity: currentIdentity, settings: currentSettings,
          sites: currentSites, orders: currentOrders, ledger: currentLedger, reconciliation: currentReconciliation,
          webhookStore: currentWebhooks, retryWebhookDelivery, maintenance,
          testSiteWebhook: options.interactive
            ? async input => ({ ...await previewWebhooks.testWebhook(input), simulated: true })
            : undefined,
          backupHealth: currentBackupHealth,
          startedAt: new Date(capturedAt - 8 * DAY), clock: liveNow, demoMode: true,
          runtimeStatus: () => ({ configured: true, transitioning: false,
            paymentRevision: currentSettings.instanceSnapshot().paymentRevision, activeProviderAccountKey: providerAccountKey,
            scanIntervalMilliseconds: 60_000, maximumSuccessAgeMilliseconds: 120_000 }),
          ledgerHealth: healthy,
          ledgerManualScan: () => ({ available: false, unavailable_reason: "demo_read_only", request: null }),
          accountHealth: () => ({ state: "healthy", lastSuccessAt: liveNow() - 2000, lastErrorCode: null, collectionReady: true }),
          reconciliationHealth: () => ({ ...healthy(), pendingOrders: 0, continuationPending: false }),
          webhookHealth: () => {
            const counts = currentWebhooks.detailedCounts({ activePendingOnly: true });
            return {
              ...healthy(),
              pendingDeliveries: counts.pending,
              queuedDeliveries: counts.queued,
              leasedDeliveries: counts.leased,
              retryWaitDeliveries: counts.retryWait,
              deadLetters: counts.dead,
            };
          },
          // Official metadata checks never start payment transports.
          updateChecker: options.updateChecker ?? {
            check: async () => ({
              status: "disabled" as const,
              current_version: APP_VERSION,
              checked_at: new Date(liveNow()).toISOString(),
              reason: "当前预览环境未启用官方更新检查。",
            }),
          },
        };
        const app = createApp({ ...dependencies, demoMode: !options.interactive });
        // Payer pages always retain the demo bootstrap and disabled payment probes.
        const publicApp = options.interactive ? createApp({ ...dependencies, demoMode: true }) : app;
        const previewInstanceId = currentDb.instanceId();
        const preview = new Hono<{ Bindings: Partial<HttpBindings> }>();
        preview.use("*", async (context, next) => {
          const marker = (options.interactive ? "interactive; storage=temporary" : "read-only") + "; health=simulated";
          context.header("X-PerPay-Demo", marker);
          const sessionAction = context.req.method === "POST" && ["/api/admin/v1/session/login", "/api/admin/v1/session/logout"].includes(context.req.path);
          const exportRead = context.req.method === "POST" && (context.req.path === "/api/admin/v1/audit-events/export" || /^\/api\/admin\/v1\/(?:sites\/[^/]+\/)?orders\/export$/.test(context.req.path));
          // Authentication, Origin, CSRF, revisions and idempotency stay in the real app.
          const localEdit = options.interactive && context.req.path.startsWith("/api/admin/v1/");
          if (!["GET", "HEAD"].includes(context.req.method) && !sessionAction && !exportRead && !localEdit) {
            return context.json({ error: { code: "demo_read_only", message: "当前操作不可用。" } }, 403);
          }
          await next();
          context.header("X-PerPay-Demo", marker);
          if (context.req.method === "POST" && context.req.path === "/api/admin/v1/session/login") {
            context.header("X-PerPay-Preview-Instance", previewInstanceId);
          }
        });
        const demoQrCache = new CollectionCodeSvgCache(24);
        // Keep QR output non-payable after reopening the database as well, strictly using site-configured QR styling.
        preview.get("/api/public/v1/checkouts/:token/qr.svg", async context => {
          const token = context.req.param("token");
          let checkout;
          try {
            checkout = currentOrders.publicCheckout(token);
          } catch {
            return publicApp.fetch(context.req.raw, context.env);
          }
          if (!checkout || checkout.checkout.status !== "OPEN" || checkout.payment.status !== "UNPAID" || !checkout.paymentInstructions) {
            return publicApp.fetch(context.req.raw, context.env);
          }
          const qrSvg = demoQrCache.render(DEMO_QR_TEXT, {
            ...(checkout.display?.qr_dot_style ? { dotStyle: checkout.display.qr_dot_style } : {}),
            ...(checkout.display?.qr_center_badge ? { centerBadge: checkout.display.qr_center_badge } : {}),
            fgColor: checkout.display?.qr_fg_color ?? null,
          });
          return new Response(qrSvg, {
            status: 200,
            headers: {
              "content-type": "image/svg+xml; charset=utf-8",
              "cache-control": "no-store",
              "x-content-type-options": "nosniff",
              "cross-origin-resource-policy": "same-origin",
              "content-security-policy": "default-src 'none'; style-src 'none'; sandbox",
            },
          });
        });
        preview.all("*", context => (context.req.path.startsWith("/checkout/") || context.req.path.startsWith("/api/public/") ? publicApp : app).fetch(context.req.raw, context.env));
        return {
          app: preview,
          database: currentDb,
          activity: currentActivity,
          backupHealth: currentBackupHealth,
          async close() {
            for (const timer of pendingRetryTimers) clearTimeout(timer);
            pendingRetryTimers.clear();
            await currentBackupHealth.stop();
            currentActivity.stop();
            currentDb.close();
            activity = undefined;
            database = undefined;
          },
        };
      } catch (error) {
        recorder?.stop();
        currentDb.close();
        activity = undefined;
        database = undefined;
        throw error;
      }
    });
    const managedHost = host;
    const preview = new Hono<{ Bindings: Partial<HttpBindings> }>();
    preview.all("*", context => managedHost.fetch(context.req.raw, context.env));
    return { app: preview, get database() { return database!; }, directory, origin, password, capturedAt, stats, scenarios, featured: featured.orderId, failed: failed.orderId, retry: retry.orderId, checkout: checkout.checkoutToken, dispose };
  } catch (error) {
    await dispose();
    throw error;
  }
}

async function main() {
  const { values } = parseArgs({ options: { port: { type: "string" }, "interactive": { type: "boolean", default: false }, "official-updates": { type: "boolean", default: false } } });
  for (const path of ["web-dist/admin/index.html", "web-dist/checkout/.vite/manifest.json"]) {
    if (!existsSync(resolve(path))) throw new Error("请先在仓库根目录执行 npm run build。");
  }
  const demo = await createPreviewDemo({
    ...(values.port === undefined ? {} : { port: Number(values.port) }),
    interactive: values.interactive,
    ...(values["official-updates"] ? { updateChecker: new OfficialUpdateChecker() } : {}),
  });
  const server = serve({ fetch: demo.app.fetch, hostname: "127.0.0.1", port: Number(new URL(demo.origin).port) }, () => {
    console.log("\nPerPay 本地预览 · " + (values.interactive ? "可编辑临时数据" : "只读") + " · 官方更新查询" + (values["official-updates"] ? "已启用" : "未启用"));
    console.log(JSON.stringify({ origin: demo.origin, password: demo.password, capturedAt: demo.capturedAt, featured: demo.featured, retry: demo.retry, failed: demo.failed, checkout: demo.checkout, checkoutExpiresAt: new Date(demo.capturedAt + 22 * MINUTE).toISOString(), orders: demo.stats.orders, daily: demo.stats.daily, directory: demo.directory, scenarios: demo.scenarios }, null, 2));
    console.log("\n访问 " + demo.origin + "/admin/，按 Ctrl+C 退出并清理临时数据。");
  });
  server.on("error", error => {
    console.error(error.message);
    process.exitCode = 1;
    void demo.dispose().catch(disposeError => console.error(disposeError));
  });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    server.close(() => { void demo.dispose().catch(error => { console.error(error); process.exitCode = 1; }); });
    if ("closeAllConnections" in server) server.closeAllConnections();
  };
  process.once("SIGINT", stop);
  process.once("SIGTERM", stop);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main().catch(error => { console.error(error); process.exitCode = 1; });
}
