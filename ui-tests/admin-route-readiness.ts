import type { Page, TestInfo } from "@playwright/test";
import { writeFileSync } from "node:fs";
import type {
  AdminLoginSessionListEnvelope,
  AlipayAccountListEnvelope,
  AuditEventPage,
} from "../web/src/api/generated/types.gen";
import { test, expect, record, type Manifest } from "./fixtures";
import { audit, screenshot } from "./audit";

export type CspViolation = {
  route: string;
  directive: string;
  blockedURI: string;
  sample: string;
};

export async function setAdminTheme(page: Page, mode: "light" | "dark") {
  await page.evaluate((next) => {
    const bridge = (
      window as Window & {
        perpayTheme?: { setPreference?: (value: string) => void };
      }
    ).perpayTheme;
    if (bridge?.setPreference) {
      bridge.setPreference(next);
    } else {
      localStorage.setItem("perpay-theme", next);
      document.documentElement.classList.toggle("dark", next === "dark");
      document.documentElement.dataset.theme = next;
    }
  }, mode);
  await expect
    .poll(() =>
      page.evaluate(
        () =>
          document.documentElement.classList.contains("dark") ||
          document.documentElement.dataset.theme === "dark",
      ),
    )
    .toBe(mode === "dark");
}

export async function installCspMonitor(page: Page) {
  await page.addInitScript(() => {
    const win = window as Window & {
      __perpayCspViolations?: Array<{
        directive: string;
        blockedURI: string;
        sample: string;
      }>;
    };
    win.__perpayCspViolations = [];
    document.addEventListener("securitypolicyviolation", (event) => {
      win.__perpayCspViolations?.push({
        directive: event.violatedDirective || event.effectiveDirective,
        blockedURI: event.blockedURI,
        sample: event.sample,
      });
    });
  });
}

export async function drainCspViolations(
  page: Page,
  route: string,
): Promise<CspViolation[]> {
  const raw = await page.evaluate(() => {
    const win = window as Window & {
      __perpayCspViolations?: Array<{
        directive: string;
        blockedURI: string;
        sample: string;
      }>;
    };
    const items = win.__perpayCspViolations ?? [];
    win.__perpayCspViolations = [];
    return items;
  });
  return raw.map((item) => ({ route, ...item }));
}

const CONTENT_SELECTOR = [
  "form",
  "table",
  '[data-slot="card"]',
  "[data-business-table]",
  "[data-detail-fields]",
  "[data-settings-summary]",
  '[data-slot="empty"]',
  "[data-onboarding-step-heading]",
  "[data-mobile-orders]",
  "[data-mobile-ledger]",
  "[data-mobile-notifications]",
  "[data-mobile-recent-orders]",
  "[data-work-items-queue]",
  '[aria-label="审计日志流"]',
].join(", ");

const ERROR_TEXT_RE =
  /未找到这条对账记录|账务冲突不存在|记录不存在|订单不存在|分组不存在|详情地址无效|设置分类不存在|网站不存在|日志不存在|请求失败/;

/** Wait until a full-page admin route settles with real content and zero skeletons. */
export async function waitForAdminRoute(page: Page, route: string) {
  await expect
    .poll(() => new URL(page.url()).searchParams.get("overlay"))
    .toBeNull();
  await expect(page.locator("main")).toHaveCount(1);
  const main = page.locator("#main-content");
  await expect(main).toBeVisible();
  await expect(main).not.toHaveAttribute("inert");

  const heading = main.getByRole("heading", { level: 1 });
  await expect(heading).toHaveCount(1);
  await expect(heading).toBeVisible();

  await expect(main.locator(CONTENT_SELECTOR).first()).toBeVisible();
  await expect(main.locator('[data-slot="skeleton"]:visible')).toHaveCount(0);
  await expect(main.locator('[aria-busy="true"]:visible')).toHaveCount(0);
  await expect(
    main.getByText(/^正在读取(?:详情|登录会话)?…$/),
  ).toHaveCount(0);
  await expect(
    main.locator("[data-request-notice], [data-read-paused]"),
  ).toHaveCount(0);
  await expect(
    main.getByRole("alert").filter({ hasText: ERROR_TEXT_RE }),
  ).toHaveCount(0);

  const requested = new URL(route, "http://admin.test");
  if (requested.pathname === "/audit") {
    const search = requested.searchParams;
    const label =
      search.get("view") === "all"
        ? "全部记录"
        : search.get("category") === "requests"
          ? "接口访问"
          : search.get("category") === "background"
            ? "后台任务"
            : search.get("category") === "maintenance"
              ? "维护活动"
              : "操作审计";
    await expect(
      main.getByRole("tab", { name: label, exact: true }),
    ).toHaveAttribute("aria-selected", "true");
  }

  await page.clock.runFor(100);
  return {
    title: (await heading.textContent())?.trim() ?? "",
    url: page.url(),
  };
}

export type AdminFixturesIds = {
  accountId: string;
  sessionId: string;
  siteId: string;
  snapshotAt: string;
  coreAuditPath: string;
  activityAuditPath: string;
};

/** Obtain real synthetic record identities through authenticated, read-only APIs. */
export async function resolveAdminFixtureIds(
  page: Page,
  manifest: Manifest,
): Promise<AdminFixturesIds> {
  const paths = [
    "/alipay-accounts",
    "/sessions",
    "/audit-events?source=core&limit=1",
    "/audit-events?source=activity&limit=1",
  ];
  const responses = await Promise.all(
    paths.map((path) => page.request.get(manifest.origin + "/api/admin/v1" + path)),
  );
  for (const [index, response] of responses.entries()) {
    expect(response.status(), paths[index]).toBe(200);
  }
  const accounts = (await responses[0]!.json()) as AlipayAccountListEnvelope;
  const sessions = (await responses[1]!.json()) as AdminLoginSessionListEnvelope;
  const core = (await responses[2]!.json()) as AuditEventPage;
  const activity = (await responses[3]!.json()) as AuditEventPage;
  const account = accounts.data[0];
  const session = sessions.data.find((item) => item.is_current) ?? sessions.data[0];
  const site = manifest.routes
    .find((route) => /^\/sites\/[^/]+\/orders$/.test(route))
    ?.split("/")[2];
  expect(account, "fixture has an actual Alipay account").toBeDefined();
  expect(session, "fixture session remains active").toBeDefined();
  expect(site, "fixture has a scoped website").toBeDefined();
  expect(core.data.length, "fixture contains saved core audit events").toBeGreaterThan(0);
  expect(
    activity.data.length,
    "fixture contains saved activity events",
  ).toBeGreaterThan(0);
  const coreEvent = core.data[0]!;
  const activityEvent = activity.data[0]!;
  return {
    accountId: account!.id,
    sessionId: session!.session_id,
    siteId: site!,
    snapshotAt: core.page.snapshot_at,
    coreAuditPath: `/audit/${coreEvent.source}/${encodeURIComponent(coreEvent.event_id)}`,
    activityAuditPath: `/audit/${activityEvent.source}/${encodeURIComponent(activityEvent.event_id)}`,
  };
}

export async function adminRouteCatalog(
  page: Page,
  manifest: Manifest,
): Promise<string[]> {
  const ids = await resolveAdminFixtureIds(page, manifest);
  return [
    ...new Set([
      ...manifest.routes,
      ...manifest.extendedRoutes,
      "/audit",
      "/audit?source=activity&category=requests",
      "/audit?source=activity&category=background",
      "/audit?category=maintenance",
      "/audit?view=all",
      "/audit/status?snapshot_at=" + encodeURIComponent(ids.snapshotAt),
      ids.coreAuditPath,
      ids.activityAuditPath,
      "/settings/backup/edit",
      "/settings/security/password",
      "/settings/security/access",
      "/settings/security/sessions/" + encodeURIComponent(ids.sessionId),
      "/settings/accounts/new",
      "/settings/accounts/" + encodeURIComponent(ids.accountId),
      ...["basic", "collection", "orders", "integration", "display"].map(
        (section) => `/sites/${ids.siteId}/settings/${section}`,
      ),
    ]),
  ];
}

export async function auditAdminRoutes(
  page: Page,
  manifest: Manifest,
  info: TestInfo,
  routes: string[],
  prefix: string,
  options: {
    screenshotRoutes?: Record<string, string>;
    runAxe?: boolean;
    captureAllScreenshots?: boolean;
  } = {},
) {
  const {
    screenshotRoutes = {},
    runAxe = true,
    captureAllScreenshots = false,
  } = options;
  const results: Array<{ route: string; url: string; failures: string[] }> = [];
  const errors: Array<{ route: string; message: string }> = [];
  const cspViolations: CspViolation[] = [];
  let currentRoute = "";
  const pageError = (error: Error) =>
    errors.push({ route: currentRoute, message: error.message });
  page.on("pageerror", pageError);
  try {
    for (const [index, route] of routes.entries()) {
      await test.step(route, async () => {
        currentRoute = route;
        const slug =
          route.split("?")[0]!.replaceAll(/[^\w-]/g, "_") || "overview";
        const id =
          screenshotRoutes[route] ??
          `${prefix}-${String(index + 1).padStart(2, "0")}-${slug}`;
        const failures: string[] = [];
        const startErrors = info.errors.length;
        const capture = async (stage: string, action: () => Promise<unknown>) => {
          try {
            await action();
          } catch (error) {
            failures.push(
              stage +
                ": " +
                (error instanceof Error ? error.message : String(error)),
            );
          }
        };
        await capture("readiness", async () => {
          await page.goto(manifest.origin + "/admin" + route);
          await waitForAdminRoute(page, route);
        });
        await capture("geometry", async () => {
          await record(page, info, { route, presentation: "full-page" });
        });
        if (captureAllScreenshots || route in screenshotRoutes) {
          await capture("screenshot", () => screenshot(page, info, id));
        }
        if (runAxe) {
          await capture("accessibility", () => audit(page, info, id));
        }
        const routeCsp = await drainCspViolations(page, route);
        if (routeCsp.length > 0) {
          cspViolations.push(...routeCsp);
          failures.push(
            "csp: " +
              routeCsp
                .map((item) => `${item.directive} (${item.sample || item.blockedURI})`)
                .join("; "),
          );
        }
        failures.push(
          ...info.errors
            .slice(startErrors)
            .map((error) => error.message ?? String(error)),
        );
        results.push({ route, url: page.url(), failures });
        console.log(
          `[admin-route-matrix] ${index + 1}/${routes.length} ${failures.length ? "FAIL" : "PASS"} ${route}`,
        );
      });
    }
  } finally {
    page.off("pageerror", pageError);
    const path = info.outputPath(prefix + "-route-matrix.json");
    writeFileSync(
      path,
      JSON.stringify(
        {
          requested: routes.length,
          completed: results.length,
          passed: results.filter(
            (result) =>
              !result.failures.length &&
              !errors.some((error) => error.route === result.route),
          ).length,
          viewport: page.viewportSize(),
          results,
          pageErrors: errors,
          cspViolations,
        },
        null,
        2,
      ),
    );
    await info.attach(prefix + "-route-matrix", {
      path,
      contentType: "application/json",
    });
  }
  expect(
    results.filter((result) => result.failures.length),
    "all requested admin routes loaded and passed geometry/accessibility",
  ).toEqual([]);
  expect(errors, "no admin route raised a browser runtime error").toEqual([]);
  expect(cspViolations, "no admin route triggered a CSP violation").toEqual([]);
  expect(results).toHaveLength(routes.length);
}
