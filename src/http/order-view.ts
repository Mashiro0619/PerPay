import type { CheckoutVerification } from "../shared/checkout-verification.ts";
import type {
  AdminOrderSummaryProjection, OrderProjection, OrderStateProjection, PublicCheckoutProjection,
} from "../orders/model.ts";

// Only these state fields are shared with the HTML bootstrap. Never copy a token or payment payload here.
export function serializeOrderState({ checkout, payment, refund }: OrderStateProjection) {
  return {
    checkout: {
      status: checkout.status,
      expires_at: new Date(checkout.expiresAt).toISOString(),
      closed_at: checkout.closedAt === null ? null : new Date(checkout.closedAt).toISOString(),
    },
    payment: {
      status: payment.status,
      basis: payment.basis,
      received_amount_cents: payment.receivedAmountCents,
    },
    refund: { status: refund.status },
  };
}

function serializeOrderProduct(order: OrderProjection | AdminOrderSummaryProjection) {
  return {
    merchant_order_no: order.merchantOrderNo,
    requested_amount_cents: order.requestedAmountCents,
    payable_amount_cents: order.payableAmountCents,
    received_amount_cents: order.receivedAmountCents,
    currency: order.currency,
    product_name: order.productName,
  };
}

export function serializeAdminOrderSummary(order: AdminOrderSummaryProjection) {
  return {
    order_id: order.orderId,
    api_client_id: order.apiClientId,
    alipay_account_id: order.alipayAccountId,
    alipay_account_name: order.alipayAccountName,
    provider_account_key: order.providerAccountKey,
    ...serializeOrderProduct(order),
    ...serializeOrderState(order),
    eligible_from: new Date(order.eligibleFrom).toISOString(),
    created_at: new Date(order.createdAt).toISOString(),
    updated_at: new Date(order.updatedAt).toISOString(),
    version: order.version,
  };
}

export function serializeOrder(order: OrderProjection, publicOrigin: string) {
  const { checkout, payment, refund } = serializeOrderState(order);
  const token = encodeURIComponent(order.checkoutToken);
  return {
    order_id: order.orderId,
    ...serializeOrderProduct(order),
    note: order.note,
    return_url: order.returnUrl,
    checkout: {
      status: checkout.status,
      token: order.checkoutToken,
      state_url: new URL(`/api/public/v1/checkouts/${token}`, publicOrigin).href,
      checkout_url: new URL(`/checkout/${token}`, publicOrigin).href,
      expires_at: checkout.expires_at,
      closed_at: checkout.closed_at,
    },
    payment,
    refund,
    notification: { notify_url: order.notification.notifyUrl },
    created_at: new Date(order.createdAt).toISOString(),
    updated_at: new Date(order.updatedAt).toISOString(),
    version: order.version,
  };
}

export function serializePublicCheckout(checkout: PublicCheckoutProjection, verification?: CheckoutVerification) {
  return {
    ...(checkout.display ? { display: checkout.display } : {}),
    merchant_order_no: checkout.merchantOrderNo,
    requested_amount_cents: checkout.requestedAmountCents,
    currency: checkout.currency,
    product_name: checkout.productName,
    return_url: checkout.returnUrl,
    payment_instructions:
      checkout.paymentInstructions === null
        ? null
        : {
            payable_amount_cents: checkout.paymentInstructions.payableAmountCents,
            currency: checkout.paymentInstructions.currency,
            collection_code_payload: checkout.paymentInstructions.collectionCodePayload,
          },
    ...serializeOrderState(checkout),
    ...(verification ? { verification } : {}),
  };
}
