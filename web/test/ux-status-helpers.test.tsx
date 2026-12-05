import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import type { AlipayAccount } from "@/api/client";
import {
  accountHealthTone,
  accountStateTone,
  isAccountProductionReady,
} from "@/lib/alipay-accounts";
import { label } from "@/lib/labels";
import {
  DeliveryStatusPill,
  OrderStatusPill,
} from "@/components/admin/status-pill";

function makeAccount(overrides: Partial<AlipayAccount> = {}): AlipayAccount {
  return {
    id: "acc_1",
    name: "测试收款账号",
    environment: "PRODUCTION",
    app_id: "2021000000000001",
    configured: true,
    enabled: true,
    revision: 1,
    sites: [],
    created_at: "2026-01-01T00:00:00Z",
    updated_at: "2026-01-01T00:00:00Z",
    health: {
      state: "healthy",
      collection_ready: true,
      last_success_at: "2026-01-01T00:01:00Z",
      last_error_code: null,
      consecutive_failures: 0,
      last_attempt_at: "2026-01-01T00:01:00Z",
    },
    ...overrides,
  } as AlipayAccount;
}

describe("ux remediation shared helpers & status pills", () => {
  it("maps webhook protocol formats to readable Chinese labels", () => {
    expect(label("NATIVE_JSON_V1")).toBe("原生 JSON");
    expect(label("EPAY_V1")).toBe("易支付 V1");
    expect(label("EPAY_V2")).toBe("易支付 V2");
  });

  it("derives accountStateTone, accountHealthTone, and isAccountProductionReady consistently", () => {
    const ready = makeAccount();
    expect(isAccountProductionReady(ready)).toBe(true);
    expect(accountStateTone(ready)).toBe("success");
    expect(accountHealthTone(ready)).toBe("success");

    const sandbox = makeAccount({ environment: "SANDBOX" });
    expect(isAccountProductionReady(sandbox)).toBe(false);
    expect(accountStateTone(sandbox)).toBe("neutral");
    expect(accountHealthTone(sandbox)).toBe("neutral");

    const notReady = makeAccount({
      health: { ...ready.health!, collection_ready: false },
    });
    expect(isAccountProductionReady(notReady)).toBe(false);
    expect(accountStateTone(notReady)).toBe("warning");

    const compensatingReady = makeAccount({
      health: {
        ...ready.health!,
        collection_ready: true,
        last_error_code: "compensation_continuation",
      },
    });
    expect(accountHealthTone(compensatingReady)).toBe("info");

    const compensatingPending = makeAccount({
      health: {
        ...ready.health!,
        collection_ready: false,
        last_error_code: "compensation_continuation",
      },
    });
    expect(accountHealthTone(compensatingPending)).toBe("warning");

    const degradedNoCode = makeAccount({
      health: {
        ...ready.health!,
        state: "degraded",
        collection_ready: false,
        last_error_code: null,
      },
    });
    expect(accountHealthTone(degradedNoCode)).toBe("danger");
  });

  it("renders 已标退款 pill alongside DISPUTED orders", () => {
    render(
      <OrderStatusPill
        paymentStatus="DISPUTED"
        checkoutStatus="CLOSED"
        refundMarked
      />,
    );
    expect(screen.getByText("已标退款")).toBeInTheDocument();
  });

  it("distinguishes delivered vs undelivered revoked webhook deliveries", () => {
    const { rerender } = render(
      <DeliveryStatusPill status="ACKNOWLEDGED" confirmationRevoked />,
    );
    expect(screen.getByText("已送达 · 原收款已撤销")).toBeInTheDocument();

    rerender(<DeliveryStatusPill status="DEAD_LETTER" confirmationRevoked />);
    expect(screen.getByText("原收款已撤销")).toBeInTheDocument();
  });
});
