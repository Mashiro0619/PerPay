import { describe, expect, it, vi } from "vitest";
import { api, invalidateSessionRequests } from "../src/api/client";
import { toast } from "../src/components/ui/toast";
import { submitManualScan } from "../src/lib/admin-batch";
import { planManualScan } from "../src/lib/manual-scan";
import { alipayAccount } from "./fixtures";

const ready = { available: true, unavailable_reason: null, request: null };
const unconfigured = { ...ready, available: false, unavailable_reason: "not_configured" } as const;
const account = { ...alipayAccount, manual_scan: ready };
const other = { ...account, id: "other" };

describe("manual scan targets", () => {
  it("never turns an explicit account into a scan of other accounts", () => {
    const accounts = [account, other];
    expect(planManualScan(unconfigured, accounts, "removed")).toMatchObject({
      target: null, message: "所选收款账号不可用，请重新选择",
    });
    expect(planManualScan(ready, accounts, "removed").target).toEqual({ accountId: "removed" });
    expect(planManualScan(unconfigured, accounts, account.id).target).toEqual({ accountId: account.id });
    expect(planManualScan(unconfigured, accounts, "").target).toBeNull();
  });

  it("does not submit an empty account filter", () => {
    expect(planManualScan(ready, [account], "").target).toBeNull();
  });

  it("does not report a previous session's scan to the next administrator", async () => {
    const toastSpy = vi.spyOn(toast, "add");
    vi.spyOn(api, "requestLedgerScan").mockRejectedValueOnce(new DOMException("Session changed", "AbortError"));
    const scan = submitManualScan({ accountId: account.id }, "ledger");
    invalidateSessionRequests();
    await scan;
    expect(toastSpy).not.toHaveBeenCalled();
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
