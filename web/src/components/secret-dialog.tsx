import { useCallback, useEffect, useRef, useState, type RefObject } from "react";
import { EyeIcon, EyeOffIcon, ShieldAlertIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CodeBlock } from "@/components/ui/code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

// Hiding a result cancels reads but never a write that can already have committed.
// Downloads survive a covering dialog, but not a protocol change or leaving the page.
export function useSecretDisplay<T>(download?: RefObject<AbortController | null>) {
  const [value, setValue] = useState<T | null>(null);
  const display = useRef<AbortController | null>(null);
  const hide = useCallback(() => {
    display.current?.abort();
    display.current = null;
    setValue(null);
  }, []);
  const clear = useCallback(() => {
    download?.current?.abort();
    hide();
  }, [download, hide]);

  useEffect(() => {
    const events = new AbortController();
    const options = { signal: events.signal };
    document.addEventListener("visibilitychange", () => { if (document.hidden) clear(); }, options);
    window.addEventListener("pagehide", clear, options);
    window.addEventListener("perpay:session-expired", clear, options);
    return () => {
      events.abort();
      download?.current?.abort();
      display.current?.abort();
      display.current = null;
    };
  }, [clear, download]);

  useEffect(() => {
    if (value === null) return;
    const timer = window.setTimeout(hide, 60_000);
    return () => window.clearTimeout(timer);
  }, [value, hide]);

  function begin() {
    const { signal } = display.current ??= new AbortController();
    return {
      signal,
      show(next: T) {
        if (signal.aborted || document.hidden) return false;
        setValue(next);
        return true;
      },
    };
  }
  return { value, begin, hide, clear };
}

/** Marked `data-private-surface` so theme view-transitions never snapshot displayed secrets. */
export function SecretDialog({
  open,
  onOpenChange,
  title,
  description,
  secret,
  secretLabel = "密钥",
  publicKey,
  publicKeyLabel = "对应公钥",
  notice,
  oneTime = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  secret: string | null;
  secretLabel?: string;
  publicKey?: string | null;
  publicKeyLabel?: string;
  notice?: string;
  /** Set true only for one-time credentials that cannot be re-viewed after closing. */
  oneTime?: boolean;
}) {
  const [revealed, setRevealed] = useState(true);

  const masked = secret ? "•".repeat(Math.min(Math.max(secret.length, 16), 48)) : "";

  return (
    <Dialog
      open={open}
      onOpenChange={onOpenChange}
      onOpenChangeComplete={(next) => {
        if (!next) setRevealed(true);
      }}
    >
      <DialogContent data-private-surface="" className="sm:max-w-xl">
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="leading-snug">{title}</DialogTitle>
          <DialogDescription>
            {description ??
              (oneTime
                ? "请先保存到业务后端。关闭后无法再次查看。"
                : "关闭、切到后台或满 1 分钟后清除明文。每次查看都会记入审计日志。")}
          </DialogDescription>
        </DialogHeader>
        {notice && (
          <Alert>
            <ShieldAlertIcon aria-hidden="true" />
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        {secret && (
          <CodeBlock
            title={secretLabel}
            value={secret}
            displayValue={revealed ? secret : masked}
            maxHeight="max-h-48"
            actions={
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-pressed={revealed}
                aria-label={revealed ? "遮挡内容" : "显示明文"}
                onClick={() => setRevealed((v) => !v)}
              >
                {revealed ? <EyeOffIcon aria-hidden="true" /> : <EyeIcon aria-hidden="true" />}
              </Button>
            }
          />
        )}
        {publicKey && (
          <CodeBlock title={publicKeyLabel} value={publicKey} maxHeight="max-h-40" />
        )}
        <DialogFooter showCloseButton />
      </DialogContent>
    </Dialog>
  );
}
