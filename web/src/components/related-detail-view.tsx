import type { RelatedDetail } from "@/components/detail-navigation";
import { AuditDetailView } from "@/features/audit/audit-detail-view";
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

export default function RelatedDetailView({ detail }: { detail: RelatedDetail }) {
  const { id, siteId, kind, orderId, source } = detail;
  switch (kind) {
    case "order":
      return <OrderDetailView orderId={id} siteId={siteId} mode="sheet" />;
    case "delivery":
      return <NotificationDetailView deliveryId={id} siteId={siteId} mode="sheet" />;
    case "ledger":
      return <LedgerDetailView ledgerEntryId={id} mode="sheet" />;
    case "evidence":
      return siteId
        ? <ReconciliationLedgerView ledgerEntryId={id} siteId={siteId} orderId={orderId} />
        : <LedgerDetailView ledgerEntryId={id} mode="sheet" />;
    case "match":
      return <MatchDetailView paymentMatchId={id} siteId={siteId} mode="sheet" />;
    case "candidate":
      return <CandidateDetailView candidateId={id} siteId={siteId} />;
    case "exception":
      return <ExceptionDetailView exceptionId={id} siteId={siteId} mode="sheet" />;
    case "conflict":
      return <ConflictDetailView conflictId={id} mode="sheet" />;
    case "audit":
      return source === "core" || source === "activity"
        ? <AuditDetailView source={source} eventId={id} mode="sheet" />
        : null;
  }
}
