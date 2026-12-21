import { AlertCircleIcon, RefreshCwIcon } from "lucide-react";
import { ApiError } from "@/api/client";
import { CopyText } from "@/components/copy-text";
import { Alert, AlertAction, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";

export function ErrorState({
  error,
  title = "读取失败",
  onRetry,
  className,
}: {
  error: unknown;
  title?: string;
  onRetry?: () => void;
  className?: string;
}) {
  const message =
    error instanceof Error && error.message
      ? error.message
      : "请求未能完成，请稍后重试。";
  const requestId = error instanceof ApiError ? error.requestId : null;

  return (
    <Alert variant="destructive" className={className}>
      <AlertCircleIcon aria-hidden="true" />
      <AlertTitle className="min-w-0 wrap-anywhere">{title}</AlertTitle>
      <AlertDescription className="flex min-w-0 flex-col gap-1">
        <span className="wrap-anywhere">{message}</span>
        {requestId && (
          <span className="inline-flex min-w-0 flex-wrap items-center gap-1 text-xs text-muted-foreground">
            <span>请求号</span>
            <CopyText value={requestId} truncate className="text-xs" label="复制请求号" />
          </span>
        )}
      </AlertDescription>
      {onRetry && (
        <AlertAction>
          <Button type="button" variant="outline" size="xs" onClick={onRetry}>
            <RefreshCwIcon data-icon="inline-start" aria-hidden="true" />
            重试
          </Button>
        </AlertAction>
      )}
    </Alert>
  );
}
