import { useState } from "react";
import { EyeIcon, EyeOffIcon, ShieldAlertIcon } from "lucide-react";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import {
  CodeBlock,
  CodeBlockActions,
  CodeBlockContent,
  CodeBlockCopyButton,
  CodeBlockHeader,
  CodeBlockTitle,
} from "@/components/ui/code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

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
                ? "请妥善保管并及时写入业务系统配置，关闭后将无法再次查看明文。"
                : "关闭弹窗、切到后台或打开满 1 分钟后会清除明文。每次点击「查看」都会记入审计日志。")}
          </DialogDescription>
        </DialogHeader>
        {notice && (
          <Alert>
            <ShieldAlertIcon aria-hidden="true" />
            <AlertDescription>{notice}</AlertDescription>
          </Alert>
        )}
        {secret && (
          <CodeBlock size="sm">
            <CodeBlockHeader>
              <CodeBlockTitle>{secretLabel}</CodeBlockTitle>
              <CodeBlockActions>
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
                <CodeBlockCopyButton value={secret} />
              </CodeBlockActions>
            </CodeBlockHeader>
            <CodeBlockContent wrap className="max-h-48">
              {revealed ? secret : masked}
            </CodeBlockContent>
          </CodeBlock>
        )}
        {publicKey && (
          <CodeBlock size="sm">
            <CodeBlockHeader>
              <CodeBlockTitle>{publicKeyLabel}</CodeBlockTitle>
              <CodeBlockActions>
                <CodeBlockCopyButton value={publicKey} />
              </CodeBlockActions>
            </CodeBlockHeader>
            <CodeBlockContent wrap className="max-h-40">
              {publicKey}
            </CodeBlockContent>
          </CodeBlock>
        )}
        <DialogFooter showCloseButton />
      </DialogContent>
    </Dialog>
  );
}
