import { useMemo } from "react";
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

export function JsonDialog({
  open,
  onOpenChange,
  title,
  description,
  value,
  label = "JSON",
  privateSurface = false,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  title: string;
  description?: string;
  value: unknown;
  label?: string;
  privateSurface?: boolean;
}) {
  const text = useMemo(() => {
    if (typeof value === "string") return value;
    try {
      return JSON.stringify(value ?? null, null, 2);
    } catch {
      return String(value);
    }
  }, [value]);

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        data-private-surface={privateSurface ? "" : undefined}
        className="sm:max-w-2xl"
      >
        <DialogHeader className="min-w-0 pr-8">
          <DialogTitle className="truncate leading-snug">{title}</DialogTitle>
          <DialogDescription className={description ? undefined : "sr-only"}>
            {description ?? title}
          </DialogDescription>
        </DialogHeader>
        <CodeBlock size="sm" className="max-h-[60dvh]">
          <CodeBlockHeader>
            <CodeBlockTitle>{label}</CodeBlockTitle>
            <CodeBlockActions>
              <CodeBlockCopyButton value={text} />
            </CodeBlockActions>
          </CodeBlockHeader>
          <CodeBlockContent wrap language={label.toUpperCase().includes("JSON") ? "json" : "text"} className="max-h-[52dvh]">
            {text}
          </CodeBlockContent>
        </CodeBlock>
        <DialogFooter showCloseButton />
      </DialogContent>
    </Dialog>
  );
}
