import { describe, expect, it } from "vitest";
import { planManualScan } from "../src/lib/manual-scan";
import { alipayAccount } from "./fixtures";

const ready = { available: true, unavailable_reason: null, request: null };
const unconfigured = { ...ready, available: false, unavailable_reason: "not_configured" } as const;
const account = { ...alipayAccount, manual_scan: ready };
const other = { ...account, id: "other" };

describe("manual scan targets", () => {
  it("never turns an explicit account into a scan of other accounts", () => {
    const accounts = [account, other];
    expect(planManualScan(unconfigured, accounts, "removed").target).toBeNull();
    expect(planManualScan(ready, accounts, "removed").target).toEqual({ accountId: "removed" });
    expect(planManualScan(unconfigured, accounts, account.id).target).toEqual({ accountId: account.id });
    expect(planManualScan(unconfigured, accounts, "").target).toBeNull();
  });

  it("falls back to available accounts for global scans only", () => {
    const accounts = [account, other, { ...account, id: "disabled", enabled: false }];
    expect(planManualScan(unconfigured, accounts).target).toEqual({ accounts: [account, other] });
    expect(planManualScan(ready, accounts).target).toEqual({ accountId: null });
  });

  it.each(["demo_read_only", "database_unavailable"] as const)("respects %s even with a ready account", (reason) => {
    const global = { ...unconfigured, unavailable_reason: reason };
    expect(planManualScan(global, [account], account.id)).toMatchObject({ reason, target: null });
    expect(planManualScan(global, [account]).target).toBeNull();
  });
});
