import { describe, expect, it } from "vitest";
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
