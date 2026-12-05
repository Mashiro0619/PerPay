import { TableRow } from "./ui/table";
import { Item } from "./ui/item";
import { useListDensity, type ListDensity } from "./list-density";
import { cn } from "cn";
import type { MouseEvent as ReactMouseEvent, ReactNode } from "react";

const interactiveTargetSelector =
  "a, button, input, select, textarea, label, summary, [role=button], [role=checkbox], [contenteditable], [data-row-action], [data-summary-actions]";

export function followRowLink(event: ReactMouseEvent<HTMLElement>) {
  if (event.defaultPrevented || ![0, 1].includes(event.button)) return;
  if (
    event.target instanceof Element &&
    event.target.closest(interactiveTargetSelector)
  )
    return;
  if (window.getSelection()?.toString()) return;
  const link =
    event.currentTarget.querySelector<HTMLAnchorElement>("a[data-row-link]");
  if (!link) return;
  event.preventDefault();
  link.dispatchEvent(
    new MouseEvent(event.button === 1 ? "auxclick" : "click", {
      bubbles: true,
      cancelable: true,
      button: event.button,
      buttons: event.buttons,
      ctrlKey: event.ctrlKey,
      metaKey: event.metaKey,
      shiftKey: event.shiftKey,
      altKey: event.altKey,
    }),
  );
}

type LinkedRowProps = {
  children: ReactNode;
  className?: string;
  rowId?: string;
  "aria-label"?: string;
};

// Only rows that lead somewhere look clickable. The row whose record is open
// stays marked, and keeps a fainter mark after the record is closed.
const linkedRowClassName =
  "has-[a[data-row-link]]:cursor-pointer has-[a[data-row-link][data-record-state=recent]]:bg-muted/50 has-[a[data-row-link][data-record-state=open]]:bg-muted";

export function LinkedTableRow({
  children,
  className,
  rowId,
  returnState,
  "aria-label": ariaLabel,
}: LinkedRowProps & { returnState?: "flash" | "recent" }) {
  return (
    <TableRow
      className={cn(linkedRowClassName, className)}
      data-business-row={rowId ?? ""}
      data-record-id={rowId || undefined}
      data-return-state={returnState}
      aria-label={ariaLabel}
      onClick={followRowLink}
      onAuxClick={followRowLink}
    >
      {children}
    </TableRow>
  );
}

export function LinkedSummaryRow({
  children,
  className,
  rowId,
  density,
  returnState,
  "aria-label": ariaLabel,
}: LinkedRowProps & { density?: ListDensity; returnState?: "flash" | "recent" }) {
  const preferredDensity = useListDensity();
  return (
    <Item
      size={(density ?? preferredDensity) === "compact" ? "xs" : "default"}
      className={cn(
        "business-summary-row min-w-0 has-[a[data-row-link]]:active:bg-muted",
        linkedRowClassName,
        className,
      )}
      data-business-row={rowId ?? ""}
      data-record-id={rowId || undefined}
      data-return-state={returnState}
      role="listitem"
      aria-label={ariaLabel}
      onClick={followRowLink}
      onAuxClick={followRowLink}
    >
      {children}
    </Item>
  );
}
