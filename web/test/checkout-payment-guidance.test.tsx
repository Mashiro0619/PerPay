import { render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { CheckoutApp } from "../src/checkout/CheckoutApp";
import type { CheckoutInitial } from "../../src/shared/checkout-view";

const epoch = Date.UTC(2026, 9, 27, 2);
function initial(payable = 1001): CheckoutInitial {
  return {
    serverTime: epoch, apiUrl: "/api/public/v1/checkouts/pct1_test",
    qrUrl: "/api/public/v1/checkouts/pct1_test/qr.svg", qrAvailable: true, initialError: null,
    checkout: {
      merchant_order_no: "guidance-order", product_name: "测试商品", requested_amount_cents: 1000,
      currency: "CNY", return_url: null,
      payment_instructions: { payable_amount_cents: payable, currency: "CNY" },
      checkout: { status: "OPEN", expires_at: new Date(epoch + 60000).toISOString(), closed_at: null },
      payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null }, refund: { status: "NONE" },
    },
  };
}
beforeEach(() => {
  vi.useFakeTimers(); vi.setSystemTime(epoch);
  vi.stubGlobal("innerWidth", 320);
  vi.spyOn(document, "hidden", "get").mockReturnValue(false);
  vi.spyOn(navigator, "onLine", "get").mockReturnValue(true);
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ data: initial().checkout }), { headers: { "content-type": "application/json" } })));
});
afterEach(() => { vi.useRealTimers(); });

describe("checkout payment essentials", () => {
  it("shows the exact payable amount and query action without verbose payment guidance or inline copy button", () => {
    render(<CheckoutApp initial={initial()} />);
    expect(document.querySelector('[data-payable-amount]')).toHaveTextContent("¥10.01");
    expect(screen.getByRole("button", { name: "我已付款，查询状态" })).toBeVisible();
    expect(screen.queryByRole("button", { name: "复制应付金额" })).not.toBeInTheDocument();
    expect(screen.queryByText(/请输入准确金额/)).not.toBeInTheDocument();
    expect(screen.queryByText(/付款后会自动查账确认/)).not.toBeInTheDocument();
  });
});

describe("checkout payable amount formatting", () => {
  it("shows the discounted payable amount and negative breakdown", () => {
    const data = initial(999);
    render(<CheckoutApp initial={data} />);
    expect(document.querySelector("[data-payable-amount]")).toHaveTextContent("¥9.99");
    expect(screen.getByText("−¥0.01")).toBeInTheDocument();
  });

  it.each([[1001, "10.01"], [1099, "10.99"], [123456789, "1,234,567.89"]])("displays exact payable cents %i as ¥%s cleanly centered", (cents, displayed) => {
    render(<CheckoutApp initial={initial(cents)} />);
    expect(document.querySelector('[data-checkout-amount]')).toHaveTextContent("¥" + displayed);
    expect(document.querySelectorAll('[data-payable-amount]')).toHaveLength(1);
    expect(screen.queryByRole("button", { name: "复制应付金额" })).not.toBeInTheDocument();
  });
});
