import { cn } from "cn"

function Skeleton({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="skeleton"
      className={cn("admin-skeleton-shimmer relative overflow-hidden rounded-md bg-muted/85", className)}
      {...props}
    />
  )
}

export { Skeleton }
