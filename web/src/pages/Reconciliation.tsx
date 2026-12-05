import { useRef, useState } from "react";
import { ArrowRight, Inbox, Link2 } from "lucide-react";
import { Navigate, useLocation, useSearchParams } from "react-router";
import { migrateMatchListSearch } from "@/lib/ledger-filters";
import { Link } from "@/navigation";
import { useOptionalSystemStatus } from "@/features/system-status";
import { MobileHeaderActions } from "@/components/admin/mobile-chrome-context";
import { PageHeader, PageShell } from "@/components/admin/page-shell";
import { useSuccessToast } from "@/components/Feedback";
import { Button, buttonVariants } from "@/components/ui/button";
import { FinancialDialog } from "./FinancialDialog";
import { LedgerList } from "./Ledger";

export default function Reconciliation() {
  const [search] = useSearchParams();
  const location = useLocation();
  const migrated = migrateMatchListSearch(search);
  if (migrated) {
    return (
      <Navigate
        replace
        to={{ pathname: location.pathname, search: "?" + migrated.toString() }}
        state={location.state}
      />
    );
  }
  const legacyTab = search.get("tab");
  if (legacyTab === "exceptions") {
    return <Navigate replace to="/work-items?type=FINANCIAL_EXCEPTION" />;
  }
  if (legacyTab === "conflicts") {
    return <Navigate replace to="/work-items?type=LEDGER_CONFLICT" />;
  }
  return <ReconciliationWorkspace />;
}

function ReconciliationWorkspace() {
  const [manualOpen, setManualOpen] = useState(false);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const successToast = useSuccessToast();
  const system = useOptionalSystemStatus();
  const openAttention =
    (system?.status.data?.data.work_items?.financial_exceptions ?? 0) +
    (system?.status.data?.data.work_items?.ledger_conflicts ?? 0);

  return (
    <PageShell width="xl">
      <MobileHeaderActions>
        <Button
          type="button"
          variant="ghost"
          size="icon"
          aria-label="人工关联收款"
          title="人工关联收款"
          onClick={(e) => {
            triggerRef.current = e.currentTarget;
            setManualOpen(true);
          }}
        >
          <Link2 aria-hidden="true" />
        </Button>
      </MobileHeaderActions>
      <PageHeader
        title="支付宝收支流水"
        description="按银行账单标准检索开放平台自动抓取的收支流水，支持一键人工关联待付订单。"
        hideActionsOnMobile
        actions={
          <>
            {openAttention > 0 && (
              <Link
                global
                to="/work-items"
                className={buttonVariants({ variant: "outline", size: "sm" })}
              >
                <Inbox data-icon="inline-start" />
                {openAttention} 项异常待核对
                <ArrowRight data-icon="inline-end" />
              </Link>
            )}
            <Button
              type="button"
              size="sm"
              onClick={(e) => {
                triggerRef.current = e.currentTarget;
                setManualOpen(true);
              }}
            >
              <Link2 data-icon="inline-start" />
              人工关联收款
            </Button>
          </>
        }
      />

      {openAttention > 0 && (
        <Link
          global
          to="/work-items"
          className="flex items-center justify-between gap-2 rounded-xl border border-amber-500/25 bg-amber-500/8 px-3.5 py-2.5 text-xs font-medium text-amber-700 active:bg-amber-500/15 md:hidden dark:text-amber-300"
        >
          <span className="flex items-center gap-2">
            <Inbox className="size-4 shrink-0" aria-hidden="true" />
            <span>{openAttention} 项异常待核对</span>
          </span>
          <ArrowRight className="size-3.5 shrink-0" aria-hidden="true" />
        </Link>
      )}

      <LedgerList />

      {manualOpen && (
        <FinancialDialog
          finalFocus={() => triggerRef.current}
          onClose={() => setManualOpen(false)}
          onSuccess={() => {
            setManualOpen(false);
            successToast("收款关联已保存");
          }}
        />
      )}
    </PageShell>
  );
}
