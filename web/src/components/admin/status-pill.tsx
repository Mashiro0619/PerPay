import type { ReactNode } from "react";
import { Badge } from "@/components/ui/badge";
import { cn } from "@/lib/utils";
import { label as domainLabel } from "@/lib/labels";

export type StatusTone = "success" | "warning" | "danger" | "info" | "neutral";

const dotClass: Record<StatusTone, string> = {
  success: "bg-emerald-500 dark:bg-emerald-400",
  warning: "bg-amber-500 dark:bg-amber-400",
  danger: "bg-destructive",
  info: "bg-sky-500 dark:bg-sky-400",
  neutral: "bg-muted-foreground/50",
};

const surfaceClass: Record<StatusTone, string> = {
  success:
    "border-emerald-500/25 bg-emerald-500/8 text-emerald-700 dark:border-emerald-400/25 dark:bg-emerald-400/10 dark:text-emerald-300",
  warning:
    "border-amber-500/30 bg-amber-500/10 text-amber-800 dark:border-amber-400/25 dark:bg-amber-400/10 dark:text-amber-300",
  danger:
    "border-destructive/25 bg-destructive/10 text-destructive dark:border-destructive/35 dark:bg-destructive/15",
  info:
    "border-sky-500/25 bg-sky-500/8 text-sky-700 dark:border-sky-400/25 dark:bg-sky-400/10 dark:text-sky-300",
  neutral: "border-border bg-muted/40 text-muted-foreground",
};

export function StatusPill({
  tone = "neutral",
  dot = true,
  pulse = false,
  children,
  className,
}: {
  tone?: StatusTone;
  dot?: boolean;
  pulse?: boolean;
  children: ReactNode;
  className?: string;
}) {
  return (
    <Badge
      variant="outline"
      className={cn("shrink-0 gap-1.5 whitespace-nowrap font-medium", surfaceClass[tone], className)}
    >
      {dot && (
        <span
          aria-hidden="true"
          className={cn(
            "size-1.5 shrink-0 rounded-full",
            dotClass[tone],
            pulse && "admin-status-pulse",
          )}
        />
      )}
      {children}
    </Badge>
  );
}

export function OrderStatusPill({
  paymentStatus,
  checkoutStatus,
  refundMarked = false,
}: {
  paymentStatus: string;
  checkoutStatus?: string;
  refundMarked?: boolean;
}) {
  if (paymentStatus === "CONFIRMED") {
    return (
      <div className="inline-flex flex-wrap items-center gap-1.5">
        <StatusPill tone="success">已确认收款</StatusPill>
        {refundMarked && <StatusPill tone="neutral" dot={false}>已标退款</StatusPill>}
      </div>
    );
  }
  if (paymentStatus === "DISPUTED") {
    return (
      <div className="inline-flex flex-wrap items-center gap-1.5">
        <StatusPill tone="danger">人工核对中</StatusPill>
        {refundMarked && <StatusPill tone="neutral" dot={false}>已标退款</StatusPill>}
      </div>
    );
  }
  if (checkoutStatus === "OPEN") {
    return <StatusPill tone="warning" pulse>待买家付款</StatusPill>;
  }
  if (checkoutStatus === "CLOSED") {
    return <StatusPill tone="neutral">已关闭</StatusPill>;
  }
  if (checkoutStatus === "EXPIRED") {
    return <StatusPill tone="neutral">超时未付</StatusPill>;
  }
  return <StatusPill tone="neutral">{domainLabel(checkoutStatus ?? paymentStatus)}</StatusPill>;
}

export function DeliveryStatusPill({
  status,
  confirmationRevoked = false,
  isLatest = true,
  pulse,
}: {
  status: string;
  confirmationRevoked?: boolean;
  isLatest?: boolean;
  pulse?: boolean;
}) {
  if (confirmationRevoked) {
    const delivered =
      status === "ACKNOWLEDGED" || status === "SUCCEEDED" || status === "DELIVERED";
    return (
      <StatusPill tone="neutral">
        {delivered ? "已送达 · 原收款已撤销" : "原收款已撤销"}
      </StatusPill>
    );
  }
  const allowPulse = pulse ?? isLatest;
  switch (status) {
    case "ACKNOWLEDGED":
    case "SUCCEEDED":
    case "DELIVERED":
      return <StatusPill tone="success">已送达</StatusPill>;
    case "DEAD_LETTER":
      return <StatusPill tone="danger">死信失败</StatusPill>;
    case "RETRY_WAIT":
      return <StatusPill tone="warning">等待重试</StatusPill>;
    case "LEASED":
      return <StatusPill tone="info" pulse={allowPulse}>投递中</StatusPill>;
    case "PENDING":
      return <StatusPill tone="info" pulse={allowPulse}>待发送</StatusPill>;
    default:
      return <StatusPill tone="neutral">{domainLabel(status)}</StatusPill>;
  }
}

export function WorkItemTypePill({ type }: { type: string }) {
  if (type === "LEDGER_CONFLICT") {
    return <StatusPill tone="danger">账本冲突</StatusPill>;
  }
  if (type === "FINANCIAL_EXCEPTION") {
    return <StatusPill tone="warning">账务异常</StatusPill>;
  }
  if (type === "NOTIFICATION_FAILURE") {
    return <StatusPill tone="danger">回调失败</StatusPill>;
  }
  return <StatusPill tone="neutral">{domainLabel(type)}</StatusPill>;
}
