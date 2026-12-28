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

// Build the input once and bind the site only at the SDK call. Both endpoints
// stay type-checked, including the case where the site has a narrower query.
type ScopedInput = { path?: object; query?: object; body?: object; signal?: AbortSignal };

function scopedResource<Args extends unknown[], Input extends ScopedInput, Data>(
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

export const fetchAnalytics = scopedResource(
  (range: 7 | 30 | 90, signal?: AbortSignal) => ({ query: { range }, signal }),
  (input) => api.getAdministratorSystemAnalytics(input),
  (input) => api.siteGetAdministratorSystemAnalytics(input),
);

export const fetchWorkItemsSummary = scopedResource(
  (signal?: AbortSignal) => ({ signal }),
  (input) => api.getAdministratorWorkItemSummary(input),
  (input) => api.siteGetAdministratorWorkItemSummary(input),
);

export const fetchWorkItems = scopedResource(
  (query: NonNullable<ListAdministratorWorkItemsData["query"]>, signal?: AbortSignal) => ({ query, signal }),
  (input) => api.listAdministratorWorkItems(input),
  ({ path, query, signal }) => api.siteListAdministratorWorkItems({ path, query: siteQuery(query), signal }),
);

export const ignoreSelectedWorkItems = scopedResource(
  (body: IgnoreSelectedWorkItemsRequest) => ({ body }),
  (input) => api.ignoreSelectedAdministratorWorkItems(input),
  ({ path, body }) => api.siteIgnoreSelectedAdministratorWorkItems({ path, body: siteBody(body) }),
);

export const ignoreAllWorkItems = scopedResource(
  (body: IgnoreAllWorkItemsRequest) => ({ body }),
  (input) => api.ignoreAllAdministratorWorkItems(input),
  ({ path, body }) => api.siteIgnoreAllAdministratorWorkItems({ path, body: siteBody(body) }),
);

export const restoreWorkItem = scopedResource(
  (type: WorkItemTarget["type"], resourceId: string, operationId: string) => ({
    path: { type, resourceId },
    body: { operation_id: operationId },
  }),
  (input) => api.restoreAdministratorWorkItem(input),
  (input) => api.siteRestoreAdministratorWorkItem(input),
);

export const fetchOrders = scopedResource(
  (query: OrdersQueryParams, signal?: AbortSignal) => ({ query, signal }),
  (input) => api.listAdministratorOrders(input),
  ({ path, query, signal }) => api.siteListAdministratorOrders({ path, query: siteQuery(query), signal }),
);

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

export const fetchWebhookDeliveries = scopedResource(
  (query: NonNullable<ListWebhookDeliveriesData["query"]>, signal?: AbortSignal) => ({ query, signal }),
  (input) => api.listWebhookDeliveries(input),
  ({ path, query, signal }) => api.siteListWebhookDeliveries({ path, query: siteQuery(query), signal }),
);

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

export const batchRetryWebhooks = scopedResource(
  (deliveryIds: string[]) => ({ body: { delivery_ids: deliveryIds } }),
  (input) => api.batchRetryWebhookDeliveries(input),
  (input) => api.siteBatchRetryWebhookDeliveries(input),
);

export const batchRedeliverWebhooks = scopedResource(
  (body: WebhookBatchRedeliverRequest) => ({ body }),
  (input) => api.batchRedeliverWebhookDeliveries(input),
  (input) => api.siteBatchRedeliverWebhookDeliveries(input),
);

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

// Only a site-scoped read can use an order to identify the ledger entry.
function ledgerRead(ledgerEntryId: string, orderId: string | undefined, signal?: AbortSignal) {
  return {
    path: { ledgerEntryId },
    query: orderId ? { order_id: orderId } : undefined,
    signal,
  };
}

export const fetchReconciliationLedger = scopedResource(
  ledgerRead,
  ({ path, signal }) => api.getReconciliationLedgerEntry({ path, signal }),
  (input) => api.siteGetReconciliationLedgerEntry(input),
);

export const fetchReconciliationLedgerCandidates = scopedResource(
  ledgerRead,
  ({ path, signal }) => api.listLedgerEntryCandidates({ path, signal }),
  (input) => api.siteListLedgerEntryCandidates(input),
);

export const submitManualSettlement = scopedResource(
  (body: ManualSettlementRequest) => ({ body }),
  (input) => api.createManualSettlement(input),
  (input) => api.siteCreateManualSettlement(input),
);

export const submitReverseMatch = scopedResource(
  (paymentMatchId: string, body: FinancialDecisionRequest) => ({ path: { paymentMatchId }, body }),
  (input) => api.reversePaymentSettlement(input),
  (input) => api.siteReversePaymentSettlement(input),
);
