"use client"

import { Switch as SwitchPrimitive } from "@base-ui/react/switch"
import { cn } from "cn"

function Switch({
  className,
  size = "default",
  ...props
}: SwitchPrimitive.Root.Props & {
  size?: "sm" | "default"
}) {
  return (
    <SwitchPrimitive.Root
      data-slot="switch"
      data-size={size}
      className={cn(
        "peer group/switch relative inline-flex shrink-0 items-center rounded-full border border-transparent transition-all outline-none group-has-[:focus-visible]/field-label:border-transparent group-has-[:focus-visible]/field-label:ring-0 after:absolute after:-inset-x-3 after:-inset-y-2 focus-visible:border-ring focus-visible:ring-3 focus-visible:ring-ring/50 aria-invalid:border-destructive aria-invalid:ring-3 aria-invalid:ring-destructive/20 data-[size=default]:h-[20px] data-[size=default]:w-[36px] data-[size=sm]:h-[16px] data-[size=sm]:w-[28px] dark:aria-invalid:border-destructive/50 dark:aria-invalid:ring-destructive/40 data-checked:bg-primary data-unchecked:bg-input dark:data-checked:bg-primary dark:data-unchecked:border-foreground/20 dark:data-unchecked:bg-muted/80 data-disabled:cursor-not-allowed data-disabled:opacity-50",
        className
      )}
      {...props}
    >
      <SwitchPrimitive.Thumb
        data-slot="switch-thumb"
        className="pointer-events-none block rounded-full bg-background shadow-sm ring-0 transition-[translate,transform,width,background-color] duration-(--motion-fast) ease-(--motion-ease-move) group-data-[size=default]/switch:size-4 group-data-[size=sm]/switch:size-3 motion-safe:group-not-data-disabled/switch:group-active/switch:group-data-[size=default]/switch:w-4.5 group-data-[size=default]/switch:data-checked:translate-x-[17px] group-data-[size=sm]/switch:data-checked:translate-x-[13px] motion-safe:group-not-data-disabled/switch:group-active/switch:group-data-[size=default]/switch:data-checked:translate-x-[15px] data-checked:bg-primary-foreground group-data-[size=default]/switch:data-unchecked:translate-x-[1px] group-data-[size=sm]/switch:data-unchecked:translate-x-[1px] dark:data-checked:bg-primary-foreground dark:data-unchecked:bg-muted-foreground/85"
      />
    </SwitchPrimitive.Root>
  )
}

export { Switch }
