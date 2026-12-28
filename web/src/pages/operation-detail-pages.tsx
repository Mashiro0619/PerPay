import { useLocation, useParams } from "react-router";
import { DetailPageHeader } from "@/components/detail-layout";
import { PageShell } from "@/components/page-header";
import { LedgerDetailView } from "@/features/ledger/ledger-detail-view";
import { NotificationDetailView } from "@/features/notifications/notification-detail-view";
import { OrderDetailView } from "@/features/orders/order-detail-view";
import {
  CandidateDetailView,
  ConflictDetailView,
  ExceptionDetailView,
  MatchDetailView,
  ReconciliationLedgerView,
} from "@/features/reconciliation/reconciliation-views";
import { scopedPath, type detailRoutes } from "@/lib/scope";

type OperationRoute = Exclude<(typeof detailRoutes)[number], { kind: "audit" }>;

export function OperationDetailView({
  kind, id, siteId, orderId, mode, fromWorkItems,
}: {
  kind: OperationRoute["kind"];
  id: string;
  siteId: string | null;
  orderId?: string;
  mode: "page" | "sheet";
  fromWorkItems?: boolean;
}) {
  // The containing sheet owns its own back stack. Standalone pages link to their list.
  function navigation(path: string, label?: string) {
    if (mode === "sheet") return { mode };
    const backTo = scopedPath(path, siteId);
    return label ? { mode, backTo, backLabel: label } : { mode, backTo };
  }

  switch (kind) {
    case "order":
      return <OrderDetailView orderId={id} siteId={siteId} {...navigation("/orders")} />;
    case "delivery":
      return (
        <NotificationDetailView
          deliveryId={id}
          siteId={siteId}
          {...(fromWorkItems
            ? navigation("/work-items", "返回待处理")
            : navigation("/notifications", "返回回调通知"))}
        />
      );
    case "ledger":
    case "evidence":
      return siteId
        ? <ReconciliationLedgerView ledgerEntryId={id} orderId={orderId} siteId={siteId} />
        : <LedgerDetailView ledgerEntryId={id} {...navigation("/ledger")} />;
    case "match":
      return (
        <MatchDetailView
          paymentMatchId={id}
          siteId={siteId}
          {...(siteId ? navigation("/orders", "返回订单") : navigation("/ledger?tab=matches", "返回关联列表"))}
        />
      );
    case "candidate":
      return <CandidateDetailView candidateId={id} siteId={siteId} />;
    case "exception":
      return (
        <ExceptionDetailView
          exceptionId={id}
          siteId={siteId}
          {...navigation("/work-items?type=FINANCIAL_EXCEPTION", "返回待处理")}
        />
      );
    case "conflict":
      return <ConflictDetailView conflictId={id} {...navigation("/work-items?type=LEDGER_CONFLICT", "返回待处理")} />;
  }
}

export default function OperationDetailPage({ route }: { route: OperationRoute }) {
  const { kind, title, parameter } = route;
  const { clientId: siteId = null, [parameter]: id = "" } = useParams();
  const { search, state } = useLocation();
  const evidence = kind === "evidence" && siteId !== null;
  const orderId = evidence ? new URLSearchParams(search).get("order_id") ?? undefined : undefined;
  return (
    <PageShell width={kind === "exception" || kind === "candidate" ? "md" : "lg"}>
      {kind === "candidate" && (
        <DetailPageHeader
          backTo={scopedPath("/work-items?type=FINANCIAL_EXCEPTION", siteId)}
          backLabel="返回待处理"
          title={title}
        />
      )}
      {evidence && <DetailPageHeader backTo={scopedPath("/orders", siteId)} backLabel="返回订单" title={title} />}
      <OperationDetailView
        key={JSON.stringify([kind, siteId, id, orderId])}
        kind={kind}
        id={id}
        siteId={siteId}
        orderId={orderId}
        mode="page"
        fromWorkItems={state?.from === "work-items"}
      />
    </PageShell>
  );
}
