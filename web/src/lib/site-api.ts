import { queryOptions } from "@tanstack/react-query";
import {
  api,
  confirmRevision,
  csvResult,
  result,
  type AdminCloseOrderRequest,
  type AdminRefundMarkRequest,
  type ExportAdministratorOrdersData,
  type FinancialDecisionRequest,
  type IgnoreAllWorkItemsRequest,
  type IgnoreSelectedWorkItemsRequest,
  type ListAdministratorOrdersData,
  type ListAdministratorWorkItemsData,
  type ListWebhookDeliveriesData,
  type ManualSettlementRequest,
  type WebhookBatchRedeliverRequest,
  type WebhookRedeliveryRequest,
  type SitePolicy,
  type WorkItemTarget,
} from "@/api/client";

export const siteDefaultsQuery = queryOptions({
  queryKey: ["site-defaults"],
  queryFn: ({ signal }) => result(api.getSiteDefaults({ signal })),
});

export async function saveSiteDefaults(revision: number, policy: SitePolicy) {
  const saved = await result(api.updateSiteDefaults({ body: { revision, policy } }));
  confirmRevision(siteDefaultsQuery.queryKey, saved);
  return saved.data;
}

export type OrdersQueryParams = NonNullable<ListAdministratorOrdersData["query"]>;

// Site routes take their scope from the path. Filters from the global workspace stay local.
function siteQuery<Q extends { api_client_id?: string }>({ api_client_id: _site, ...query }: Q) {
  return query;
}

function siteBody<B extends { api_client_id?: string; api_client_ids?: string[] }>(
  { api_client_id: _site, api_client_ids: _sites, ...body }: B,
) {
  return body;
}

function siteEntry(
  clientId: string,
  ledgerEntryId: string,
  orderId: string | undefined,
  signal?: AbortSignal,
) {
  return {
    path: { clientId, ledgerEntryId },
    query: orderId ? { order_id: orderId } : undefined,
    signal,
  };
}

export function fetchAnalytics(clientId: string | null, range: 7 | 30 | 90, signal?: AbortSignal) {
  return result(
    clientId
      ? api.siteGetAdministratorSystemAnalytics({ path: { clientId }, query: { range }, signal })
      : api.getAdministratorSystemAnalytics({ query: { range }, signal }),
  );
}

export function fetchWorkItemsSummary(clientId: string | null, signal?: AbortSignal) {
  return result(
    clientId
      ? api.siteGetAdministratorWorkItemSummary({ path: { clientId }, signal })
      : api.getAdministratorWorkItemSummary({ signal }),
  );
}

export function fetchWorkItems(
  clientId: string | null,
  query: NonNullable<ListAdministratorWorkItemsData["query"]>,
  signal?: AbortSignal,
) {
  return result(
    clientId
      ? api.siteListAdministratorWorkItems({ path: { clientId }, query: siteQuery(query), signal })
      : api.listAdministratorWorkItems({ query, signal }),
  );
}

export function ignoreSelectedWorkItems(clientId: string | null, body: IgnoreSelectedWorkItemsRequest) {
  return result(
    clientId
      ? api.siteIgnoreSelectedAdministratorWorkItems({ path: { clientId }, body: siteBody(body) })
      : api.ignoreSelectedAdministratorWorkItems({ body }),
  );
}

export function ignoreAllWorkItems(clientId: string | null, body: IgnoreAllWorkItemsRequest) {
  return result(
    clientId
      ? api.siteIgnoreAllAdministratorWorkItems({ path: { clientId }, body: siteBody(body) })
      : api.ignoreAllAdministratorWorkItems({ body }),
  );
}

export function restoreWorkItem(
  clientId: string | null,
  type: WorkItemTarget["type"],
  resourceId: string,
  operationId: string,
) {
  const body = { operation_id: operationId };
  return result(
    clientId
      ? api.siteRestoreAdministratorWorkItem({ path: { clientId, type, resourceId }, body })
      : api.restoreAdministratorWorkItem({ path: { type, resourceId }, body }),
  );
}

export function fetchOrders(clientId: string | null, query: OrdersQueryParams, signal?: AbortSignal) {
  return result(
    clientId
      ? api.siteListAdministratorOrders({ path: { clientId }, query: siteQuery(query), signal })
      : api.listAdministratorOrders({ query, signal }),
  );
}

export function exportOrdersCsv(
  clientId: string | null,
  body: ExportAdministratorOrdersData["body"],
) {
  return csvResult(
    clientId
      ? api.siteExportAdministratorOrders({ path: { clientId }, body: siteBody(body), parseAs: "text" })
      : api.exportAdministratorOrders({ body, parseAs: "text" }),
  );
}

export function fetchOrderDetail(clientId: string | null, orderId: string, signal?: AbortSignal) {
  return result(
    clientId
      ? api.siteGetAdministratorOrder({ path: { clientId, orderId }, signal })
      : api.getAdministratorOrder({ path: { orderId }, signal }),
  );
}

export function orderCheckoutRedirectUrl(clientId: string | null, orderId: string): string {
  const scope = clientId ? `/sites/${encodeURIComponent(clientId)}` : "";
  return `/api/admin/v1${scope}/orders/${encodeURIComponent(orderId)}/checkout`;
}

export function fetchOrderDeliveries(clientId: string | null, orderId: string, signal?: AbortSignal) {
  return result(
    clientId
      ? api.siteListAdministratorOrderWebhookDeliveries({ path: { clientId, orderId }, signal })
      : api.listAdministratorOrderWebhookDeliveries({ path: { orderId }, signal }),
  );
}

export function closeOrder(clientId: string | null, orderId: string, body: AdminCloseOrderRequest) {
  return result(
    clientId
      ? api.siteCloseAdministratorOrder({ path: { clientId, orderId }, body })
      : api.closeAdministratorOrder({ path: { orderId }, body }),
  );
}

export function setOrderRefundMark(
  clientId: string | null,
  orderId: string,
  body: AdminRefundMarkRequest,
) {
  return result(
    clientId
      ? api.siteSetAdministratorRefundMark({ path: { clientId, orderId }, body })
      : api.setAdministratorRefundMark({ path: { orderId }, body }),
  );
}

export function createTestPayment(
  scopedSiteId: string | null,
  apiClientId: string,
  testPaymentId: string,
  amountCents: number,
) {
  const body = { test_payment_id: testPaymentId, amount_cents: amountCents };
  return result(
    scopedSiteId && scopedSiteId === apiClientId
      ? api.siteCreateAdministratorTestPayment({ path: { clientId: scopedSiteId }, body })
      : api.createAdministratorTestPayment({ body: { api_client_id: apiClientId, ...body } }),
  );
}

export function fetchWebhookDeliveries(
  clientId: string | null,
  query: NonNullable<ListWebhookDeliveriesData["query"]>,
  signal?: AbortSignal,
) {
  return result(
    clientId
      ? api.siteListWebhookDeliveries({ path: { clientId }, query: siteQuery(query), signal })
      : api.listWebhookDeliveries({ query, signal }),
  );
}

export function fetchWebhookDelivery(
  clientId: string | null,
  deliveryId: string,
  signal?: AbortSignal,
) {
  return result(
    clientId
      ? api.siteGetWebhookDelivery({ path: { clientId, deliveryId }, signal })
      : api.getWebhookDelivery({ path: { deliveryId }, signal }),
  );
}

export function fetchWebhookAttempts(
  clientId: string | null,
  deliveryId: string,
  signal?: AbortSignal,
) {
  return result(
    clientId
      ? api.siteListWebhookDeliveryAttempts({ path: { clientId, deliveryId }, signal })
      : api.listWebhookDeliveryAttempts({ path: { deliveryId }, signal }),
  );
}

export function retryWebhook(clientId: string | null, deliveryId: string) {
  return result(
    clientId
      ? api.siteRetryWebhookDelivery({ path: { clientId, deliveryId }, body: {} })
      : api.retryWebhookDelivery({ path: { deliveryId }, body: {} }),
  );
}

export function redeliverWebhook(
  clientId: string | null,
  deliveryId: string,
  body: WebhookRedeliveryRequest,
) {
  return result(
    clientId
      ? api.siteRedeliverWebhookDelivery({ path: { clientId, deliveryId }, body })
      : api.redeliverWebhookDelivery({ path: { deliveryId }, body }),
  );
}

export function batchRetryWebhooks(clientId: string | null, deliveryIds: string[]) {
  const body = { delivery_ids: deliveryIds };
  return result(
    clientId
      ? api.siteBatchRetryWebhookDeliveries({ path: { clientId }, body })
      : api.batchRetryWebhookDeliveries({ body }),
  );
}

export function batchRedeliverWebhooks(clientId: string | null, body: WebhookBatchRedeliverRequest) {
  return result(
    clientId
      ? api.siteBatchRedeliverWebhookDeliveries({ path: { clientId }, body })
      : api.batchRedeliverWebhookDeliveries({ body }),
  );
}

export function fetchPaymentMatch(
  clientId: string | null,
  paymentMatchId: string,
  signal?: AbortSignal,
) {
  return result(
    clientId
      ? api.siteGetPaymentMatch({ path: { clientId, paymentMatchId }, signal })
      : api.getPaymentMatch({ path: { paymentMatchId }, signal }),
  );
}

export function fetchFinancialException(
  clientId: string | null,
  exceptionId: string,
  signal?: AbortSignal,
) {
  return result(
    clientId
      ? api.siteGetFinancialException({ path: { clientId, exceptionId }, signal })
      : api.getFinancialException({ path: { exceptionId }, signal }),
  );
}

export function fetchMatchCandidate(
  clientId: string | null,
  candidateId: string,
  signal?: AbortSignal,
) {
  return result(
    clientId
      ? api.siteGetReconciliationCandidate({ path: { clientId, candidateId }, signal })
      : api.getReconciliationCandidate({ path: { candidateId }, signal }),
  );
}

export function fetchReconciliationLedger(
  clientId: string | null,
  ledgerEntryId: string,
  orderId: string | undefined,
  signal?: AbortSignal,
) {
  return result(
    clientId
      ? api.siteGetReconciliationLedgerEntry(siteEntry(clientId, ledgerEntryId, orderId, signal))
      : api.getReconciliationLedgerEntry({ path: { ledgerEntryId }, signal }),
  );
}

export function fetchReconciliationLedgerCandidates(
  clientId: string | null,
  ledgerEntryId: string,
  orderId: string | undefined,
  signal?: AbortSignal,
) {
  return result(
    clientId
      ? api.siteListLedgerEntryCandidates(siteEntry(clientId, ledgerEntryId, orderId, signal))
      : api.listLedgerEntryCandidates({ path: { ledgerEntryId }, signal }),
  );
}

export function submitManualSettlement(clientId: string | null, body: ManualSettlementRequest) {
  return result(
    clientId
      ? api.siteCreateManualSettlement({ path: { clientId }, body })
      : api.createManualSettlement({ body }),
  );
}

export function submitReverseMatch(
  clientId: string | null,
  paymentMatchId: string,
  body: FinancialDecisionRequest,
) {
  return result(
    clientId
      ? api.siteReversePaymentSettlement({ path: { clientId, paymentMatchId }, body })
      : api.reversePaymentSettlement({ path: { paymentMatchId }, body }),
  );
}
