import { useMemo } from "react";
import { CodeBlock } from "@/components/ui/code-block";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";

function JsonPreview({ label, value }: { label: string; value: unknown }) {
  const text = useMemo(() => {
    if (typeof value === "string") return value;
    try {
      return JSON.stringify(value ?? null, null, 2) ?? String(value);
    } catch {
      return String(value);
    }
  }, [value]);

  return (
    <CodeBlock
      title={label}
      value={text}
      language={label.toUpperCase().includes("JSON") ? "json" : "text"}
      className="max-h-[60dvh]"
      maxHeight="max-h-[52dvh]"
    />
  );
}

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
        <JsonPreview label={label} value={value} />
        <DialogFooter showCloseButton />
      </DialogContent>
    </Dialog>
  );
}
