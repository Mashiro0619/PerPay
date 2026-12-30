import { describe, expect, it } from "vitest";
import { auditFieldLabel } from "../src/lib/audit-fields";
import { auditActionLabel, auditSubjectTypeLabel } from "../src/lib/audit-labels";
import {
  conflictReasonLabel,
  formatBytes,
  ledgerStateSpec,
  formatRelativeAge,
  orderPrimaryStatus,
  webhookErrorLabel,
  webhookEventLabel,
} from "../src/lib/labels";
import { formatPercent } from "../src/lib/format";
import { checkoutLogoDataUrl } from "../src/lib/logo-png";
import {
  detailTarget,
  extractSiteScope,
  safeNextPath,
  scopedPath,
  stripSiteScope,
  switchScopePath,
  workItemDetailPath,
} from "../src/lib/scope";

describe("admin scope routing helpers", () => {
  it("extracts site scope while ignoring reserved /sites subpaths", () => {
    expect(extractSiteScope("/")).toBeNull();
    expect(extractSiteScope("/sites")).toBeNull();
    expect(extractSiteScope("/sites/new")).toBeNull();
    expect(extractSiteScope("/sites/defaults")).toBeNull();
    expect(extractSiteScope("/sites/shop-main")).toBe("shop-main");
    expect(extractSiteScope("/sites/shop-main/orders/123")).toBe("shop-main");
  });

  it("uses the router's case-insensitive, decoded sections while preserving identifiers", () => {
    const path = "/%53it%65s/%53hop-A/%6FrDeRs/Order%2Fx";
    expect(extractSiteScope(path)).toBe("Shop-A");
    expect(stripSiteScope(path)).toBe("/orders/Order%2Fx");
    expect(switchScopePath(path, "Shop-B")).toBe("/sites/Shop-B/orders");
    expect(switchScopePath("/SiTeS/Shop-A/NOTIFICATIONS", null)).toBe("/notifications");
    expect(extractSiteScope("/sites/%6Eew")).toBeNull();
    expect(extractSiteScope("/sites/%ZZ/orders")).toBeNull();
    expect(extractSiteScope("/sites/%2558/orders")).toBe("%58");
  });

  it("builds scoped paths and mirrors pages when switching scope", () => {
    expect(scopedPath("/orders", null)).toBe("/orders");
    expect(scopedPath("/orders", "store")).toBe("/sites/store/orders");
    expect(scopedPath("/", "store")).toBe("/sites/store");

    expect(switchScopePath("/orders", "store")).toBe("/sites/store/orders");
    expect(switchScopePath("/sites/store/notifications", "docs")).toBe("/sites/docs/notifications");
    expect(switchScopePath("/sites/store/work-items", null)).toBe("/work-items");
    expect(switchScopePath("/sites/store/settings/display", null)).toBe("/sites");
    expect(switchScopePath("/ledger", "store")).toBe("/sites/store");
  });

  it("routes work items to matching global or site detail URLs", () => {
    expect(
      workItemDetailPath({ type: "NOTIFICATION_FAILURE", resource_id: "d1" }, "store"),
    ).toBe("/sites/store/notifications/d1");
    expect(
      workItemDetailPath({ type: "FINANCIAL_EXCEPTION", resource_id: "e1" }, null),
    ).toBe("/reconciliation/exceptions/e1");
    expect(
      workItemDetailPath({ type: "LEDGER_CONFLICT", resource_id: "c1" }, "store"),
    ).toBe("/reconciliation/conflicts/c1");
  });

  it("keeps ledger evidence bound to its site and order while global records stay unscoped", () => {
    expect(detailTarget("ledger", "L/2", "s#1", "a+b ?")).toEqual({
      to: "/sites/s%231/reconciliation/ledger/L%2F2?order_id=a%2Bb%20%3F",
      returnLabel: "返回流水",
    });
    expect(detailTarget("ledger", "L/2", "store")).toEqual({
      to: "/sites/store/reconciliation/ledger/L%2F2",
      returnLabel: "返回流水",
    });
    expect(detailTarget("ledger", "L/2", null, "a+b ?").to).toBe("/ledger/L%2F2");
    expect(detailTarget("conflict", "#1", "store").to).toBe("/reconciliation/conflicts/%231");
    expect(detailTarget("candidate", "x%2F", "store")).toEqual({
      to: "/sites/store/reconciliation/candidates/x%252F",
      returnLabel: "返回候选记录",
    });
  });

  it("sanitizes next redirect paths against open redirects and auth loops", () => {
    expect(safeNextPath("/orders?q=abc")).toBe("/orders?q=abc");
    expect(safeNextPath("//evil.example/x")).toBe("/");
    expect(safeNextPath("https://evil.example/x")).toBe("/");
    expect(safeNextPath("/login?next=/orders")).toBe("/");
    expect(safeNextPath("/setup")).toBe("/");
    expect(safeNextPath(null)).toBe("/");
  });
});

describe("admin domain labels & formatters", () => {
  it("reserves exact percentages for all or none", () => {
    expect(formatPercent(203, 204)).toBe("99.5%");
    expect(formatPercent(9999, 10000)).toBe(">99.9%");
    expect(formatPercent(100, 100)).toBe("100%");
    expect(formatPercent(1, 200)).toBe("<1%");
    expect(formatPercent(0, 200)).toBe("0%");
    expect(formatPercent(83, 100)).toBe("83%");
  });

  it("treats inherited object names as unknown fields and never as ledger states", () => {
    for (const key of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(ledgerStateSpec(key)).toEqual({ label: key, tone: "muted" });
      expect(auditFieldLabel(key)).toBe(key);
      expect(auditFieldLabel(`metadata.${key}`)).toBe(`metadata.${key}`);
      expect(auditActionLabel(key)).toBe(key);
      expect(auditSubjectTypeLabel(key)).toBe(key);
      expect(conflictReasonLabel(` ${key} `)).toBe(` ${key} `);
      expect(webhookErrorLabel(key)).toBe(key);
      expect(webhookEventLabel(key)).toBe(key);
    }
  });

  it("maps combined payment and checkout statuses cleanly", () => {
    expect(orderPrimaryStatus("CONFIRMED", "EXPIRED")).toEqual({ label: "已确认", tone: "success" });
    expect(orderPrimaryStatus("DISPUTED", "OPEN")).toEqual({ label: "有争议", tone: "danger" });
    expect(orderPrimaryStatus("UNPAID", "OPEN")).toEqual({ label: "待付款", tone: "warning" });
    expect(orderPrimaryStatus("UNPAID", "CLOSED")).toEqual({ label: "已关闭", tone: "muted" });
    expect(orderPrimaryStatus("UNPAID", "EXPIRED")).toEqual({ label: "已过期", tone: "muted" });
  });

  it("formats byte sizes, ages, and webhook event labels", () => {
    expect(formatBytes(null)).toBe("—");
    expect(formatBytes(512)).toBe("512 B");
    expect(formatBytes(2048)).toBe("2.0 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.00 MB");

    expect(formatRelativeAge(12_000)).toBe("12 秒前");
    expect(formatRelativeAge(180_000)).toBe("3 分钟前");
    expect(formatRelativeAge(7_200_000)).toBe("2 小时前");

    expect(webhookEventLabel("PAYMENT_CONFIRMED")).toBe("确认收款");
    expect(webhookEventLabel("payment.confirmed")).toBe("确认收款");
  });

  it("rejects malformed base64 checkout logos", () => {
    expect(checkoutLogoDataUrl(null)).toBeNull();
    expect(checkoutLogoDataUrl("not-a-valid-png")).toBeNull();
  });
});
