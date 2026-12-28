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
  type SdkReply,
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

// Each resource prepares the same request in both views. Only its site path differs.
function scopedResource<Args extends unknown[], Input extends { path: object }, Data>(
  request: (...args: Args) => Input,
  globalRequest: (input: Input) => Promise<SdkReply<Data>>,
  siteRequest: (input: Input & { path: { clientId: string } }) => Promise<SdkReply<NoInfer<Data>>>,
) {
  return (clientId: string | null, ...args: Args) => {
    const input = request(...args);
    return result(clientId
      ? siteRequest({ ...input, path: { ...input.path, clientId } })
      : globalRequest(input));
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

export const restoreWorkItem = scopedResource(
  (type: WorkItemTarget["type"], resourceId: string, operationId: string) => ({
    path: { type, resourceId },
    body: { operation_id: operationId },
  }),
  (input) => api.restoreAdministratorWorkItem(input),
  (input) => api.siteRestoreAdministratorWorkItem(input),
);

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

const orderRead = (orderId: string, signal?: AbortSignal) => ({ path: { orderId }, signal });

export const fetchOrderDetail = scopedResource(
  orderRead,
  (input) => api.getAdministratorOrder(input),
  (input) => api.siteGetAdministratorOrder(input),
);

export function orderCheckoutRedirectUrl(clientId: string | null, orderId: string): string {
  const scope = clientId ? `/sites/${encodeURIComponent(clientId)}` : "";
  return `/api/admin/v1${scope}/orders/${encodeURIComponent(orderId)}/checkout`;
}

export const fetchOrderDeliveries = scopedResource(
  orderRead,
  (input) => api.listAdministratorOrderWebhookDeliveries(input),
  (input) => api.siteListAdministratorOrderWebhookDeliveries(input),
);

export const closeOrder = scopedResource(
  (orderId: string, body: AdminCloseOrderRequest) => ({ path: { orderId }, body }),
  (input) => api.closeAdministratorOrder(input),
  (input) => api.siteCloseAdministratorOrder(input),
);

export const setOrderRefundMark = scopedResource(
  (orderId: string, body: AdminRefundMarkRequest) => ({ path: { orderId }, body }),
  (input) => api.setAdministratorRefundMark(input),
  (input) => api.siteSetAdministratorRefundMark(input),
);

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

const deliveryRead = (deliveryId: string, signal?: AbortSignal) => ({ path: { deliveryId }, signal });

export const fetchWebhookDelivery = scopedResource(
  deliveryRead,
  (input) => api.getWebhookDelivery(input),
  (input) => api.siteGetWebhookDelivery(input),
);

export const fetchWebhookAttempts = scopedResource(
  deliveryRead,
  (input) => api.listWebhookDeliveryAttempts(input),
  (input) => api.siteListWebhookDeliveryAttempts(input),
);

export const retryWebhook = scopedResource(
  (deliveryId: string) => ({ path: { deliveryId }, body: {} }),
  (input) => api.retryWebhookDelivery(input),
  (input) => api.siteRetryWebhookDelivery(input),
);

export const redeliverWebhook = scopedResource(
  (deliveryId: string, body: WebhookRedeliveryRequest) => ({ path: { deliveryId }, body }),
  (input) => api.redeliverWebhookDelivery(input),
  (input) => api.siteRedeliverWebhookDelivery(input),
);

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

export const fetchPaymentMatch = scopedResource(
  (paymentMatchId: string, signal?: AbortSignal) => ({ path: { paymentMatchId }, signal }),
  (input) => api.getPaymentMatch(input),
  (input) => api.siteGetPaymentMatch(input),
);

export const fetchFinancialException = scopedResource(
  (exceptionId: string, signal?: AbortSignal) => ({ path: { exceptionId }, signal }),
  (input) => api.getFinancialException(input),
  (input) => api.siteGetFinancialException(input),
);

export const fetchMatchCandidate = scopedResource(
  (candidateId: string, signal?: AbortSignal) => ({ path: { candidateId }, signal }),
  (input) => api.getReconciliationCandidate(input),
  (input) => api.siteGetReconciliationCandidate(input),
);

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

export const submitReverseMatch = scopedResource(
  (paymentMatchId: string, body: FinancialDecisionRequest) => ({ path: { paymentMatchId }, body }),
  (input) => api.reversePaymentSettlement(input),
  (input) => api.siteReversePaymentSettlement(input),
);
