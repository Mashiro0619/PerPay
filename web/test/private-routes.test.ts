import { describe, expect, it, vi } from "vitest";
import { applyThemePreferenceValue } from "../src/theme";
import { isPrivateRoute, stripAdminBasePath } from "../src/lib/private-routes";

describe("sensitive route snapshots", () => {
  it.each([
    "/sites",
    "/sites/new",
    "/sites/defaults",
    "/sites/site_example",
    "/settings/security",
    "/%73ettings/display",
    "/%53it%65s/Shop-A/orders",
    "/%74est-payment",
    "/%61ccounts/account-id",
    "/Settings/Security",
    "/Sites/site_example/settings/integration",
    "/TEST-PAYMENT",
    "/Login",
    "/Setup",
    "//settings/security",
    "///sites/new?tab=1#top",
    "settings/backup",
  ])("does not animate or retain a view-transition image for %s", path => {
    expect(isPrivateRoute(path)).toBe(true);
  });

  it("keeps ordinary order-list navigation eligible for motion", () => {
    expect(isPrivateRoute("/orders")).toBe(false);
    expect(isPrivateRoute("/")).toBe(false);
    expect(isPrivateRoute("/reconciliation")).toBe(false);
  });

  it("strips SPA base path case-insensitively", () => {
    expect(stripAdminBasePath("/admin/settings/security", "/admin/")).toBe("/settings/security");
    expect(stripAdminBasePath("/Admin/Settings/security", "/admin/")).toBe("/Settings/security");
    expect(stripAdminBasePath("/admin", "/admin/")).toBe("/");
    expect(stripAdminBasePath("/console/sites", "/console/")).toBe("/sites");
  });
});

it("ignores a late transition update after the next choice no longer needs animation", async () => {
  const setPreference = vi.fn();
  const skipTransition = vi.fn();
  const finished = Promise.withResolvers<void>();
  let update!: () => void;
  vi.stubGlobal("perpayTheme", { setPreference, getSystemTheme: () => "light" });
  Object.defineProperty(document, "startViewTransition", {
    configurable: true,
    value: (callback: () => void) => {
      update = callback;
      return { skipTransition, finished: finished.promise };
    },
  });
  try {
    applyThemePreferenceValue("light", "dark");
    applyThemePreferenceValue("light", "system");
    update();
    finished.resolve();
    await finished.promise;
    expect(setPreference.mock.calls).toEqual([["system"]]);
    expect(skipTransition).toHaveBeenCalledOnce();
    expect(document.documentElement.dataset.themeTransition).toBeUndefined();
  } finally {
    Reflect.deleteProperty(document, "startViewTransition");
    delete document.documentElement.dataset.themeTransition;
  }
});
