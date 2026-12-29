import * as React from "react"
import { cn } from "cn"
import { styledSlot } from "./styled-slot"

function Table({
  className,
  containerClassName,
  containerLabel,
  containerLabelledBy,
  containerTabIndex,
  ...props
}: React.ComponentProps<"table"> & {
  containerClassName?: string
  containerLabel?: string
  containerLabelledBy?: string
  containerTabIndex?: number
}) {
  const hasLabel = Boolean(containerLabel || containerLabelledBy)
  return (
    <div
      data-slot="table-container"
      role={hasLabel ? "region" : undefined}
      aria-label={containerLabel}
      aria-labelledby={containerLabelledBy}
      tabIndex={containerTabIndex}
      className={cn("relative w-full overflow-x-auto", containerClassName)}
    >
      <table
        data-slot="table"
        className={cn("w-full caption-bottom text-sm", className)}
        {...props}
      />
    </div>
  )
}

const TableHeader = styledSlot(
  "thead",
  "table-header",
  "[&_tr]:border-b"
)

const TableBody = styledSlot(
  "tbody",
  "table-body",
  "[&_tr:last-child]:border-0"
)

const TableFooter = styledSlot(
  "tfoot",
  "table-footer",
  "border-t bg-muted/50 font-medium [&>tr]:last:border-b-0"
)

const TableRow = styledSlot(
  "tr",
  "table-row",
  "border-b transition-colors hover:bg-muted/50 has-aria-expanded:bg-muted/50 data-[state=selected]:bg-muted"
)

const TableHead = styledSlot(
  "th",
  "table-head",
  "h-9 px-2 text-left align-middle text-xs font-medium whitespace-nowrap text-muted-foreground [&:has([role=checkbox])]:pr-0"
)

const TableCell = styledSlot(
  "td",
  "table-cell",
  "p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0"
)

export {
  Table,
  TableHeader,
  TableBody,
  TableFooter,
  TableHead,
  TableRow,
  TableCell,
}
