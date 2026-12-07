import {
  api,
  csvResult,
  result,
  type AdminCloseOrderEnvelope,
  type AdminOrderDetailEnvelope,
  type AdminOrderPageEnvelope,
  type AdminRefundMarkEnvelope,
  type AdminWorkItemPageEnvelope,
  type AdminWorkItemTypeFilter,
  type FinancialDecisionEnvelope,
  type FinancialExceptionEnvelope,
  type IgnoreAllWorkItemsEnvelope,
  type IgnoreSelectedWorkItemsEnvelope,
  type MatchCandidateEnvelope,
  type MatchCandidateListEnvelope,
  type OrderEnvelope,
  type OrderWebhookDeliveryPageEnvelope,
  type PaymentMatchEnvelope,
  type ReconciliationLedgerEntryEnvelope,
  type RestoreWorkItemEnvelope,
  type SystemAnalyticsEnvelope,
  type WebhookAttemptListEnvelope,
  type WebhookBatchRedeliverEnvelope,
  type WebhookBatchRetryEnvelope,
  type WebhookDeliveryDetailEnvelope,
  type WebhookDeliveryPageEnvelope,
  type WebhookDeliveryStatus,
  type WebhookRedeliveryEnvelope,
  type WebhookRetryEnvelope,
} from "@/api/client";

export type OrdersQueryParams = {
  alipay_account_id?: string;
  api_client_id?: string;
  created_from?: string;
  created_to?: string;
  checkout_status?: "OPEN" | "EXPIRED" | "CLOSED";
  payment_status?: "UNPAID" | "CONFIRMED" | "DISPUTED";
  q?: string;
  sort_by?: "created_at" | "payable_amount_cents" | "received_amount_cents";
  sort_order?: "asc" | "desc";
  limit?: number;
  cursor?: string;
};

export function fetchAnalytics(
  clientId: string | null,
  range: 7 | 30 | 90,
  signal?: AbortSignal,
): Promise<SystemAnalyticsEnvelope> {
  if (clientId) {
    return result(api.siteGetAdministratorSystemAnalytics({ path: { clientId }, query: { range }, signal }));
  }
  return result(api.getAdministratorSystemAnalytics({ query: { range }, signal }));
}

export function fetchWorkItemsSummary(
  clientId: string | null,
  signal?: AbortSignal,
): Promise<{ data: { total: number } }> {
  if (clientId) {
    return result(api.siteGetAdministratorWorkItemSummary({ path: { clientId }, signal }));
  }
  return result(api.getAdministratorWorkItemSummary({ signal }));
}

export function fetchWorkItems(
  clientId: string | null,
  query: {
    api_client_id?: string;
    type?: AdminWorkItemTypeFilter;
    visibility?: "ACTIVE" | "IGNORED";
    q?: string;
    sort_by?: "actionable_at" | "created_at" | "ignored_at" | "priority";
    sort_order?: "asc" | "desc";
    limit?: number;
    cursor?: string;
  },
  signal?: AbortSignal,
): Promise<AdminWorkItemPageEnvelope> {
  if (clientId) {
    const { api_client_id: _omit, ...rest } = query;
    return result(api.siteListAdministratorWorkItems({ path: { clientId }, query: rest, signal }));
  }
  return result(api.listAdministratorWorkItems({ query, signal }));
}

export function ignoreSelectedWorkItems(
  clientId: string | null,
  body: {
    operation_id: string;
    api_client_id?: string;
    items: Array<{
      type: "FINANCIAL_EXCEPTION" | "LEDGER_CONFLICT" | "NOTIFICATION_FAILURE";
      resource_id: string;
    }>;
  },
): Promise<IgnoreSelectedWorkItemsEnvelope> {
  if (clientId) {
    const { api_client_id: _omit, ...rest } = body;
    return result(api.siteIgnoreSelectedAdministratorWorkItems({ path: { clientId }, body: rest }));
  }
  return result(api.ignoreSelectedAdministratorWorkItems({ body }));
}

export function ignoreAllWorkItems(
  clientId: string | null,
  body: {
    operation_id: string;
    api_client_id?: string;
    type: AdminWorkItemTypeFilter;
    resource_id?: string;
    q?: string;
  },
): Promise<IgnoreAllWorkItemsEnvelope> {
  if (clientId) {
    const { api_client_id: _omit, ...rest } = body;
    return result(api.siteIgnoreAllAdministratorWorkItems({ path: { clientId }, body: rest }));
  }
  return result(api.ignoreAllAdministratorWorkItems({ body }));
}

export function restoreWorkItem(
  clientId: string | null,
  type: "FINANCIAL_EXCEPTION" | "LEDGER_CONFLICT" | "NOTIFICATION_FAILURE",
  resourceId: string,
  operationId: string,
): Promise<RestoreWorkItemEnvelope> {
  if (clientId) {
    return result(
      api.siteRestoreAdministratorWorkItem({
        path: { clientId, type, resourceId },
        body: { operation_id: operationId },
      }),
    );
  }
  return result(
    api.restoreAdministratorWorkItem({
      path: { type, resourceId },
      body: { operation_id: operationId },
    }),
  );
}

export function fetchOrders(
  clientId: string | null,
  query: OrdersQueryParams,
  signal?: AbortSignal,
): Promise<AdminOrderPageEnvelope> {
  if (clientId) {
    const { api_client_id: _omit, ...rest } = query;
    return result(api.siteListAdministratorOrders({ path: { clientId }, query: rest, signal }));
  }
  return result(api.listAdministratorOrders({ query, signal }));
}

/** Always calls the global export route (with api_client_id when scoped) so read-only demo export remains allowed. */
export function exportOrdersCsv(
  clientId: string | null,
  body: {
    api_client_id?: string;
    created_from: string;
    created_to: string;
    q?: string;
    sort_by?: "created_at" | "payable_amount_cents" | "received_amount_cents";
    sort_order?: "asc" | "desc";
    payment_status?: "UNPAID" | "CONFIRMED" | "DISPUTED";
    checkout_status?: "OPEN" | "EXPIRED" | "CLOSED";
  },
): Promise<Blob> {
  return csvResult(
    api.exportAdministratorOrders({
      body: {
        ...body,
        ...(clientId ? { api_client_id: clientId } : {}),
      },
      parseAs: "text",
    }),
  );
}

export function fetchOrderDetail(
  clientId: string | null,
  orderId: string,
  signal?: AbortSignal,
): Promise<AdminOrderDetailEnvelope> {
  if (clientId) {
    return result(api.siteGetAdministratorOrder({ path: { clientId, orderId }, signal }));
  }
  return result(api.getAdministratorOrder({ path: { orderId }, signal }));
}

export function fetchOrderByMerchantNo(
  clientId: string,
  merchantOrderNo: string,
  useSiteScope: boolean,
  signal?: AbortSignal,
): Promise<AdminOrderDetailEnvelope> {
  if (useSiteScope) {
    return result(api.siteGetAdministratorOrderByMerchantNumber({ path: { clientId, merchantOrderNo }, signal }));
  }
  return result(
    api.getAdministratorOrderByMerchantNumber({
      path: { merchantOrderNo },
      query: { api_client_id: clientId },
      signal,
    }),
  );
}

export function orderCheckoutRedirectUrl(clientId: string | null, orderId: string): string {
  if (clientId) {
    return `/api/admin/v1/sites/${encodeURIComponent(clientId)}/orders/${encodeURIComponent(orderId)}/checkout`;
  }
  return `/api/admin/v1/orders/${encodeURIComponent(orderId)}/checkout`;
}

export function fetchOrderDeliveries(
  clientId: string | null,
  orderId: string,
  signal?: AbortSignal,
): Promise<OrderWebhookDeliveryPageEnvelope> {
  if (clientId) {
    return result(api.siteListAdministratorOrderWebhookDeliveries({ path: { clientId, orderId }, signal }));
  }
  return result(api.listAdministratorOrderWebhookDeliveries({ path: { orderId }, signal }));
}

export function closeOrder(
  clientId: string | null,
  orderId: string,
  body: { operation_id: string; reason?: string },
): Promise<AdminCloseOrderEnvelope> {
  if (clientId) {
    return result(api.siteCloseAdministratorOrder({ path: { clientId, orderId }, body }));
  }
  return result(api.closeAdministratorOrder({ path: { orderId }, body }));
}

export function setOrderRefundMark(
  clientId: string | null,
  orderId: string,
  body: { operation_id: string; version: number; marked: boolean; note?: string },
): Promise<AdminRefundMarkEnvelope> {
  if (clientId) {
    return result(api.siteSetAdministratorRefundMark({ path: { clientId, orderId }, body }));
  }
  return result(api.setAdministratorRefundMark({ path: { orderId }, body }));
}

export function createTestPayment(
  scopedSiteId: string | null,
  apiClientId: string,
  testPaymentId: string,
  amountCents: number,
): Promise<OrderEnvelope> {
  if (scopedSiteId && scopedSiteId === apiClientId) {
    return result(
      api.siteCreateAdministratorTestPayment({
        path: { clientId: scopedSiteId },
        body: { test_payment_id: testPaymentId, amount_cents: amountCents },
      }),
    );
  }
  return result(
    api.createAdministratorTestPayment({
      body: { api_client_id: apiClientId, test_payment_id: testPaymentId, amount_cents: amountCents },
    }),
  );
}

export function fetchWebhookDeliveries(
  clientId: string | null,
  query: {
    api_client_id?: string;
    created_from?: string;
    created_to?: string;
    status?: WebhookDeliveryStatus;
    q?: string;
    sort_by?: "created_at" | "attempt_count" | "next_attempt_at";
    sort_order?: "asc" | "desc";
    limit?: number;
    cursor?: string;
  },
  signal?: AbortSignal,
): Promise<WebhookDeliveryPageEnvelope> {
  if (clientId) {
    const { api_client_id: _omit, ...rest } = query;
    return result(api.siteListWebhookDeliveries({ path: { clientId }, query: rest, signal }));
  }
  return result(api.listWebhookDeliveries({ query, signal }));
}

export function fetchWebhookDelivery(
  clientId: string | null,
  deliveryId: string,
  signal?: AbortSignal,
): Promise<WebhookDeliveryDetailEnvelope> {
  if (clientId) {
    return result(api.siteGetWebhookDelivery({ path: { clientId, deliveryId }, signal }));
  }
  return result(api.getWebhookDelivery({ path: { deliveryId }, signal }));
}

export function fetchWebhookAttempts(
  clientId: string | null,
  deliveryId: string,
  signal?: AbortSignal,
): Promise<WebhookAttemptListEnvelope> {
  if (clientId) {
    return result(api.siteListWebhookDeliveryAttempts({ path: { clientId, deliveryId }, signal }));
  }
  return result(api.listWebhookDeliveryAttempts({ path: { deliveryId }, signal }));
}

export function retryWebhook(clientId: string | null, deliveryId: string): Promise<WebhookRetryEnvelope> {
  if (clientId) {
    return result(api.siteRetryWebhookDelivery({ path: { clientId, deliveryId }, body: {} }));
  }
  return result(api.retryWebhookDelivery({ path: { deliveryId }, body: {} }));
}

export function redeliverWebhook(
  clientId: string | null,
  deliveryId: string,
  body: { redelivery_id: string; reason: string },
): Promise<WebhookRedeliveryEnvelope> {
  if (clientId) {
    return result(api.siteRedeliverWebhookDelivery({ path: { clientId, deliveryId }, body }));
  }
  return result(api.redeliverWebhookDelivery({ path: { deliveryId }, body }));
}

export function batchRetryWebhooks(
  clientId: string | null,
  deliveryIds: string[],
): Promise<WebhookBatchRetryEnvelope> {
  if (clientId) {
    return result(api.siteBatchRetryWebhookDeliveries({ path: { clientId }, body: { delivery_ids: deliveryIds } }));
  }
  return result(api.batchRetryWebhookDeliveries({ body: { delivery_ids: deliveryIds } }));
}

export function batchRedeliverWebhooks(
  clientId: string | null,
  body: { operation_id: string; reason: string; delivery_ids: string[] },
): Promise<WebhookBatchRedeliverEnvelope> {
  if (clientId) {
    return result(api.siteBatchRedeliverWebhookDeliveries({ path: { clientId }, body }));
  }
  return result(api.batchRedeliverWebhookDeliveries({ body }));
}

export function fetchPaymentMatch(
  clientId: string | null,
  paymentMatchId: string,
  signal?: AbortSignal,
): Promise<PaymentMatchEnvelope> {
  if (clientId) {
    return result(api.siteGetPaymentMatch({ path: { clientId, paymentMatchId }, signal }));
  }
  return result(api.getPaymentMatch({ path: { paymentMatchId }, signal }));
}

export function fetchFinancialException(
  clientId: string | null,
  exceptionId: string,
  signal?: AbortSignal,
): Promise<FinancialExceptionEnvelope> {
  if (clientId) {
    return result(api.siteGetFinancialException({ path: { clientId, exceptionId }, signal }));
  }
  return result(api.getFinancialException({ path: { exceptionId }, signal }));
}

export function fetchMatchCandidate(
  clientId: string | null,
  candidateId: string,
  signal?: AbortSignal,
): Promise<MatchCandidateEnvelope> {
  if (clientId) {
    return result(api.siteGetReconciliationCandidate({ path: { clientId, candidateId }, signal }));
  }
  return result(api.getReconciliationCandidate({ path: { candidateId }, signal }));
}

export function fetchReconciliationLedger(
  clientId: string | null,
  ledgerEntryId: string,
  orderId: string | undefined,
  signal?: AbortSignal,
): Promise<ReconciliationLedgerEntryEnvelope> {
  if (clientId) {
    return result(
      api.siteGetReconciliationLedgerEntry({
        path: { clientId, ledgerEntryId },
        query: orderId ? { order_id: orderId } : undefined,
        signal,
      }),
    );
  }
  return result(api.getReconciliationLedgerEntry({ path: { ledgerEntryId }, signal }));
}

export function fetchReconciliationLedgerCandidates(
  clientId: string | null,
  ledgerEntryId: string,
  orderId: string | undefined,
  signal?: AbortSignal,
): Promise<MatchCandidateListEnvelope> {
  if (clientId) {
    return result(
      api.siteListLedgerEntryCandidates({
        path: { clientId, ledgerEntryId },
        query: orderId ? { order_id: orderId } : undefined,
        signal,
      }),
    );
  }
  return result(api.listLedgerEntryCandidates({ path: { ledgerEntryId }, signal }));
}

export function submitManualSettlement(
  clientId: string | null,
  body: { financial_operation_id: string; order_id: string; ledger_entry_id: string; reason?: string | null },
): Promise<FinancialDecisionEnvelope> {
  if (clientId) {
    return result(api.siteCreateManualSettlement({ path: { clientId }, body }));
  }
  return result(api.createManualSettlement({ body }));
}

export function submitReverseMatch(
  clientId: string | null,
  paymentMatchId: string,
  body: { financial_operation_id: string; reason: string },
): Promise<FinancialDecisionEnvelope> {
  if (clientId) {
    return result(api.siteReversePaymentSettlement({ path: { clientId, paymentMatchId }, body }));
  }
  return result(api.reversePaymentSettlement({ path: { paymentMatchId }, body }));
}
