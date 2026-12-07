import { useLocation, useParams, useSearchParams } from "react-router";
import { DetailPageHeader } from "@/components/detail-layout";
import { PageShell } from "@/components/page-header";
import { useWorkspace } from "@/context/workspace";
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
import { scopedPath } from "@/lib/scope";

export function OrderDetailPage() {
  const { orderId = "" } = useParams();
  const { siteId } = useWorkspace();
  return (
    <PageShell width="lg">
      <OrderDetailView
        key={`${siteId ?? "all"}:${orderId}`}
        orderId={orderId}
        siteId={siteId}
        mode="page"
        backTo={scopedPath("/orders", siteId)}
      />
    </PageShell>
  );
}

export function NotificationDetailPage() {
  const { deliveryId = "" } = useParams();
  const { siteId } = useWorkspace();
  const fromWorkItems = (useLocation().state as { from?: string } | null)?.from === "work-items";
  return (
    <PageShell width="lg">
      <NotificationDetailView
        key={`${siteId ?? "all"}:${deliveryId}`}
        deliveryId={deliveryId}
        siteId={siteId}
        mode="page"
        backTo={scopedPath(fromWorkItems ? "/work-items" : "/notifications", siteId)}
        backLabel={fromWorkItems ? "返回待处理" : "返回回调通知"}
      />
    </PageShell>
  );
}

export function LedgerDetailPage() {
  const { ledgerEntryId = "" } = useParams();
  return (
    <PageShell width="lg">
      <LedgerDetailView
        key={ledgerEntryId}
        ledgerEntryId={ledgerEntryId}
        mode="page"
        backTo="/ledger"
      />
    </PageShell>
  );
}

export function ExceptionDetailPage() {
  const { exceptionId = "" } = useParams();
  const { siteId } = useWorkspace();
  const fromWorkItems = (useLocation().state as { from?: string } | null)?.from === "work-items";
  return (
    <PageShell width="md">
      <ExceptionDetailView
        key={`${siteId ?? "all"}:${exceptionId}`}
        exceptionId={exceptionId}
        siteId={siteId}
        mode="page"
        backTo={
          fromWorkItems || siteId
            ? scopedPath("/work-items", siteId)
            : "/ledger?tab=exceptions"
        }
        backLabel={fromWorkItems || siteId ? "返回待处理" : "返回账务异常"}
      />
    </PageShell>
  );
}

export function ConflictDetailPage() {
  const { conflictId = "" } = useParams();
  const fromWorkItems = (useLocation().state as { from?: string } | null)?.from === "work-items";
  return (
    <PageShell width="lg">
      <ConflictDetailView
        key={conflictId}
        conflictId={conflictId}
        mode="page"
        backTo={fromWorkItems ? "/work-items" : "/ledger?tab=conflicts"}
        backLabel={fromWorkItems ? "返回待处理" : "返回账本冲突"}
      />
    </PageShell>
  );
}

export function MatchDetailPage() {
  const { paymentMatchId = "" } = useParams();
  const { siteId } = useWorkspace();
  return (
    <PageShell width="lg">
      <MatchDetailView
        key={`${siteId ?? "all"}:${paymentMatchId}`}
        paymentMatchId={paymentMatchId}
        siteId={siteId}
        mode="page"
        backTo={siteId ? scopedPath("/orders", siteId) : "/ledger?tab=matches"}
        backLabel={siteId ? "返回订单" : "返回收款关联"}
      />
    </PageShell>
  );
}

export function CandidateDetailPage() {
  const { candidateId = "" } = useParams();
  const { siteId } = useWorkspace();
  return (
    <PageShell width="md">
      <DetailPageHeader
        backTo={siteId ? scopedPath("/work-items", siteId) : "/ledger?tab=exceptions"}
        backLabel="返回"
        title="候选匹配"
      />
      <CandidateDetailView
        key={`${siteId ?? "all"}:${candidateId}`}
        candidateId={candidateId}
        siteId={siteId}
      />
    </PageShell>
  );
}

export function ReconciliationLedgerPage() {
  const { ledgerEntryId = "" } = useParams();
  const [searchParams] = useSearchParams();
  const { siteId } = useWorkspace();
  const orderId = searchParams.get("order_id") ?? undefined;
  return (
    <PageShell width="md">
      <DetailPageHeader
        backTo={siteId ? scopedPath("/work-items", siteId) : "/ledger"}
        backLabel={siteId ? "返回待处理" : "返回流水对账"}
        title="对账流水视图"
      />
      <ReconciliationLedgerView
        key={`${siteId ?? "all"}:${ledgerEntryId}:${orderId ?? ""}`}
        ledgerEntryId={ledgerEntryId}
        orderId={orderId}
        siteId={siteId}
      />
    </PageShell>
  );
}
