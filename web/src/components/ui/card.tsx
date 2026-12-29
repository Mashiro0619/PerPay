import * as React from "react"
import { cn } from "cn"
import { styledSlot } from "./styled-slot"

function Card({
  className,
  size = "default",
  ...props
}: React.ComponentProps<"div"> & { size?: "default" | "sm" }) {
  return (
    <div
      data-slot="card"
      data-size={size}
      className={cn(
        "group/card flex min-w-0 flex-col gap-(--card-spacing) overflow-hidden rounded-xl bg-card py-(--card-spacing) text-sm text-card-foreground shadow-[0_1px_2px_0_oklch(0_0_0/4%)] ring-1 ring-foreground/10 dark:shadow-none [--card-spacing:--spacing(4)] has-data-[slot=card-footer]:pb-0 has-[>img:first-child]:pt-0 data-[size=sm]:[--card-spacing:--spacing(3)] data-[size=sm]:has-data-[slot=card-footer]:pb-0 *:[img:first-child]:rounded-t-xl *:[img:last-child]:rounded-b-xl",
        className
      )}
      {...props}
    />
  )
}

const CardHeader = styledSlot(
  "div",
  "card-header",
  "group/card-header @container/card-header grid auto-rows-min items-start gap-1 rounded-t-xl px-(--card-spacing) has-data-[slot=card-action]:grid-cols-[1fr_auto] has-data-[slot=card-description]:grid-rows-[auto_auto] [.border-b]:pb-(--card-spacing)"
)

const CardTitle = styledSlot(
  "div",
  "card-title",
  "text-base leading-snug font-medium group-data-[size=sm]/card:text-sm"
)

const CardDescription = styledSlot(
  "div",
  "card-description",
  "text-sm text-pretty text-muted-foreground"
)

const CardAction = styledSlot(
  "div",
  "card-action",
  "col-start-2 row-span-2 row-start-1 self-start justify-self-end"
)

const CardContent = styledSlot(
  "div",
  "card-content",
  "min-w-0 px-(--card-spacing)"
)

const CardFooter = styledSlot(
  "div",
  "card-footer",
  "flex min-w-0 items-center rounded-b-xl border-t bg-muted/50 p-(--card-spacing)"
)

export {
  Card,
  CardHeader,
  CardFooter,
  CardTitle,
  CardAction,
  CardDescription,
  CardContent,
}
