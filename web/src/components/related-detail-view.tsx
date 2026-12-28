import type { RelatedDetail } from "@/components/detail-navigation";
import { AuditDetailView } from "@/features/audit/audit-detail-view";
import { OperationDetailView } from "@/pages/operation-detail-pages";

export default function RelatedDetailView({ detail }: { detail: RelatedDetail }) {
  const { id, siteId, kind, orderId, source } = detail;
  if (!id) return null;
  if (kind === "audit") {
    return !siteId && (source === "core" || source === "activity")
      ? <AuditDetailView source={source} eventId={id} mode="sheet" />
      : null;
  }
  if (siteId && (kind === "ledger" || kind === "conflict")) return null;
  return <OperationDetailView kind={kind} id={id} siteId={siteId} orderId={orderId} mode="sheet" />;
}
