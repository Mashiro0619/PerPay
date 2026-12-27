import type { CheckoutInitial, CheckoutViewOrder } from "../../src/shared/checkout-view";

type OrderFixture = Pick<CheckoutViewOrder,
  "merchant_order_no" | "product_name" | "requested_amount_cents" | "return_url"
> & {
  payable_amount_cents: number;
  status?: CheckoutViewOrder["checkout"]["status"];
  expiresInMs?: number;
};

export function checkoutFixture(
  serverTime: number,
  token: string,
  { payable_amount_cents, status = "OPEN", expiresInMs = 60000, ...order }: OrderFixture,
): CheckoutInitial {
  const apiUrl = "/api/public/v1/checkouts/" + token;
  return {
    serverTime,
    apiUrl,
    qrUrl: apiUrl + "/qr.svg",
    qrAvailable: true,
    initialError: null,
    checkout: {
      ...order,
      currency: "CNY",
      payment_instructions: status === "OPEN" ? { payable_amount_cents, currency: "CNY" } : null,
      checkout: {
        status,
        expires_at: new Date(serverTime + expiresInMs).toISOString(),
        closed_at: status === "OPEN" ? null : new Date(serverTime).toISOString(),
      },
      payment: { status: "UNPAID", basis: "NONE", received_amount_cents: null },
      refund: { status: "NONE" },
    },
  };
}
