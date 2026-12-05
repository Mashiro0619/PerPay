import { test, login } from "./fixtures";
import {
  auditAdminRoutes,
  installCspMonitor,
  resolveAdminFixtureIds,
  setAdminTheme,
} from "./admin-route-readiness";

test.describe("admin desktop route matrix", () => {
  test("1440x900 dark mode covers core, detail, site workspace, and settings routes", async ({
    page,
    manifest,
  }, info) => {
    test.setTimeout(300_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await installCspMonitor(page);
    await login(page, manifest);
    await setAdminTheme(page, "dark");

    const ids = await resolveAdminFixtureIds(page, manifest);
    const featuredOrder = manifest.details.orderPaid!;
    const notificationHttp = manifest.details.notificationHttp!;
    const accountRoute = `/settings/accounts/${encodeURIComponent(ids.accountId)}`;
    const sessionRoute = `/settings/security/sessions/${encodeURIComponent(ids.sessionId)}`;

    const routes = [
      "/",
      "/work-items",
      "/orders",
      featuredOrder,
      "/reconciliation",
      manifest.details.ledgerIdentical!,
      manifest.details.matchInferred!,
      manifest.details.exceptionOpen!,
      manifest.details.conflictDuplicateOpen!,
      "/notifications",
      notificationHttp,
      "/sites",
      "/sites/new",
      "/sites/defaults",
      `/sites/${ids.siteId}`,
      `/sites/${ids.siteId}/orders`,
      `/sites/${ids.siteId}/settings/basic`,
      `/sites/${ids.siteId}/settings/collection`,
      `/sites/${ids.siteId}/settings/orders`,
      `/sites/${ids.siteId}/settings/integration`,
      `/sites/${ids.siteId}/settings/display`,
      "/settings/accounts",
      "/settings/accounts/new",
      accountRoute,
      "/settings/collection-policy",
      "/settings/backup",
      "/settings/backup/edit",
      "/settings/security",
      "/settings/security/password",
      "/settings/security/access",
      sessionRoute,
      "/settings/display",
      "/settings/advanced",
      "/settings/onboarding/check",
      "/audit",
      "/audit?source=activity&category=requests",
      "/audit?view=all",
      "/audit/status?snapshot_at=" + encodeURIComponent(ids.snapshotAt),
      ids.coreAuditPath,
      "/system",
      "/test-payment",
    ];

    await auditAdminRoutes(page, manifest, info, routes, "desktop-dark-1440", {
      runAxe: true,
      screenshotRoutes: {
        "/": "overview-dark",
        "/work-items": "work-items-dark",
        "/orders": "orders-dark",
        [featuredOrder]: "order-detail-dark",
        [notificationHttp]: "notification-detail-dark",
        "/reconciliation": "ledger-dark",
        [accountRoute]: "account-detail-dark",
        "/settings/backup": "backup-dark",
        "/settings/backup/edit": "backup-edit-dark",
        "/system": "system-dark",
        "/audit": "audit-dark",
      },
    });
  });

  test("1440x900 light mode keeps contrast, layout, and CSP clean on primary screens", async ({
    page,
    manifest,
  }, info) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 1440, height: 900 });
    await installCspMonitor(page);
    await login(page, manifest);
    await setAdminTheme(page, "light");

    const ids = await resolveAdminFixtureIds(page, manifest);
    const featuredOrder = manifest.details.orderPaid!;
    const accountRoute = `/settings/accounts/${encodeURIComponent(ids.accountId)}`;

    const routes = [
      "/",
      "/work-items",
      "/orders",
      featuredOrder,
      "/reconciliation",
      "/notifications",
      "/sites",
      "/sites/defaults",
      "/settings/accounts",
      accountRoute,
      "/settings/collection-policy",
      "/settings/backup",
      "/settings/backup/edit",
      "/settings/security",
      "/settings/security/password",
      "/settings/security/access",
      "/system",
      "/audit",
    ];

    await auditAdminRoutes(page, manifest, info, routes, "desktop-light-1440", {
      runAxe: true,
      screenshotRoutes: {
        "/": "overview-light",
        "/sites": "sites-light",
        [accountRoute]: "account-detail-light",
        "/system": "system-light",
      },
    });
  });

  test("960x760 compact desktop has zero horizontal overflow across key routes", async ({
    page,
    manifest,
  }, info) => {
    test.setTimeout(240_000);
    await page.setViewportSize({ width: 960, height: 760 });
    await installCspMonitor(page);
    await login(page, manifest);
    await setAdminTheme(page, "dark");

    const ids = await resolveAdminFixtureIds(page, manifest);
    const routes = [
      "/",
      "/work-items",
      "/orders",
      "/reconciliation",
      "/notifications",
      "/sites",
      `/settings/accounts/${encodeURIComponent(ids.accountId)}`,
      "/settings/backup",
      "/system",
      "/audit",
    ];

    await auditAdminRoutes(page, manifest, info, routes, "desktop-960", {
      runAxe: false,
      screenshotRoutes: {
        "/": "overview-960",
        "/work-items": "work-items-960",
      },
    });
  });
});
