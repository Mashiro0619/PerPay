import { cn } from "cn"
import { Loader2Icon } from "lucide-react"

function Spinner({ className, ...props }: React.ComponentProps<"svg">) {
  return (
    <Loader2Icon
      data-slot="spinner"
      role="status"
      aria-label="加载中"
      className={cn(
        "size-4 animate-spin in-data-[size=xs]:size-3 in-data-[size=sm]:size-3.5",
        className,
      )}
      {...props}
    />
  )
}

export { Spinner }
