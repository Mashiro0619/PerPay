import type { ReactNode } from "react";
import type { UseQueryResult } from "@tanstack/react-query";
import { CopyText } from "@/components/copy-text";
import { MetaRow, MobileBackLink } from "@/components/detail-layout";
import { DetailLink } from "@/components/detail-navigation";
import { ErrorState } from "@/components/error-state";
import { Button } from "@/components/ui/button";
import { Skeleton } from "@/components/ui/skeleton";
import type { detailTarget } from "@/lib/scope";

export type RecordView = {
  kind: "order" | "ledger" | "notification";
  mode: "page" | "sheet";
  backTo?: string;
  backLabel: string;
};

const labels = { order: "订单", ledger: "流水记录", notification: "通知记录" };
const orderColumns = "grid grid-cols-1 gap-6 xl:@min-[52rem]/main:grid-cols-[minmax(0,1fr)_21rem] xl:@min-[52rem]/main:gap-8";

function BackLink({ mode, backTo, backLabel }: RecordView) {
  return mode === "page" && backTo ? <MobileBackLink to={backTo} label={backLabel} /> : null;
}

export function RecordFallback({ view, query }: {
  view: RecordView;
  query: Pick<UseQueryResult, "isPending" | "error" | "refetch">;
}) {
  const { kind, mode } = view;
  const order = kind === "order";
  if (!query.isPending) {
    return (
      <div className="flex flex-col gap-4">
        <BackLink {...view} />
        <ErrorState
          error={query.error ?? new Error(`找不到该${labels[kind]}。`)}
          onRetry={() => void query.refetch()}
        />
      </div>
    );
  }
  if (mode === "sheet") {
    return (
      <div className="flex flex-col gap-4">
        <Skeleton className="h-24 w-full rounded-xl" />
        <Skeleton className="h-40 w-full rounded-xl" />
        {order && <Skeleton className="h-32 w-full rounded-xl" />}
      </div>
    );
  }

  const ledger = kind === "ledger";
  return (
    <div className="flex flex-col gap-6">
      <BackLink {...view} />
      {ledger ? <Skeleton className="h-24 w-full rounded-xl" /> : (
        <div className="flex flex-col gap-2">
          <Skeleton className="h-4 w-24" />
          <Skeleton className={order ? "h-10 w-48" : "h-8 w-52"} />
          <Skeleton className={order ? "h-4 w-64" : "h-4 w-72"} />
        </div>
      )}
      {order ? (
        <div className={orderColumns}>
          <div className="flex flex-col gap-6">
            <Skeleton className="h-36 w-full rounded-xl" />
            <Skeleton className="h-36 w-full rounded-xl" />
          </div>
          <Skeleton className="h-72 w-full rounded-xl" />
        </div>
      ) : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_336px]">
          <Skeleton className={ledger ? "h-44 w-full rounded-xl" : "h-48 w-full rounded-xl"} />
          <Skeleton className={ledger ? "h-60 w-full rounded-xl" : "h-64 w-full rounded-xl"} />
        </div>
      )}
    </div>
  );
}

export function CopyRow({ label, value, wrap = false }: { label: string; value: string; wrap?: boolean }) {
  return (
    <MetaRow
      label={label}
      value={<CopyText subtle value={value} label={label} wrap={wrap} truncate={!wrap} />}
    />
  );
}

export function RecordButton({ target, children, variant = "ghost" }: {
  target: ReturnType<typeof detailTarget>;
  children: string;
  variant?: "ghost" | "outline";
}) {
  return (
    <Button variant={variant} size="xs" render={<DetailLink {...target} />} nativeButton={false}>
      {children}
    </Button>
  );
}

export function RecordDot() {
  return <span aria-hidden="true" className="inline-block size-0.5 shrink-0 rounded-full bg-muted-foreground/55" />;
}

type Heading = {
  context: ReactNode;
  title: string;
  status: ReactNode;
  description: ReactNode;
};

export function RecordLayout({
  view, heading, actions, alerts, summary, children,
}: {
  view: RecordView;
  heading: Heading;
  actions: ReactNode;
  alerts: ReactNode;
  summary: ReactNode;
  children: ReactNode;
}) {
  const notification = view.kind === "notification";
  if (view.mode === "sheet") {
    return (
      <div className="flex flex-col gap-5">
        <div className={notification
          ? "flex flex-col gap-3 border-b border-border/75 pb-4"
          : "flex flex-wrap items-center justify-between gap-2 border-b border-border/75 pb-4"}
        >
          <div className="flex flex-wrap items-center gap-2">
            {!notification && (
              <span className="text-2xl font-semibold tracking-[-0.03em] text-foreground tabular-nums">
                {heading.title}
              </span>
            )}
            {heading.status}
          </div>
          {notification && heading.description}
          {actions}
        </div>
        {alerts}
        {summary}
        {children}
      </div>
    );
  }

  // Orders can be constrained by the main container even on wide screens.
  const order = view.kind === "order";
  return (
    <div className="flex flex-col gap-6">
      <header className="flex flex-col gap-3 border-b border-border/75 pb-5">
        <BackLink {...view} />
        <div className="flex flex-col gap-4 md:@min-[24rem]/main:flex-row md:@min-[24rem]/main:items-end md:@min-[24rem]/main:justify-between">
          <div className="flex min-w-0 flex-col gap-1.5">
            <p className={notification
              ? "flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground"
              : "flex flex-wrap items-center gap-1.5 text-xs text-muted-foreground tabular-nums"}
            >
              {heading.context}
            </p>
            <div className="flex flex-wrap items-center gap-2.5">
              <h1 className={notification
                ? "min-w-0 text-[22px] leading-tight font-semibold tracking-[-0.025em] text-foreground md:text-2xl"
                : "text-3xl leading-none font-semibold tracking-[-0.03em] text-foreground tabular-nums md:text-[34px]"}
              >
                {heading.title}
              </h1>
              {heading.status}
            </div>
            {heading.description}
          </div>
          {actions}
        </div>
      </header>
      <div className={order ? orderColumns : "grid grid-cols-1 gap-6 xl:grid-cols-[minmax(0,1fr)_336px] xl:gap-8"}>
        <div className="flex min-w-0 flex-col gap-6">
          {alerts}
          {children}
        </div>
        <aside className={order
          ? "order-first flex min-w-0 flex-col gap-4 self-start xl:@min-[52rem]/main:sticky xl:@min-[52rem]/main:top-[calc(var(--header-height)+1rem)] xl:@min-[52rem]/main:order-none"
          : "order-first min-w-0 self-start xl:sticky xl:top-[calc(var(--header-height)+1rem)] xl:order-none"}
        >
          {summary}
        </aside>
      </div>
    </div>
  );
}
