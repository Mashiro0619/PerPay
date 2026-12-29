import * as React from "react"
import { Popover as PopoverPrimitive } from "@base-ui/react/popover"
import { cn } from "cn"

function Popover({ ...props }: PopoverPrimitive.Root.Props) {
  return <PopoverPrimitive.Root data-slot="popover" {...props} />
}

function PopoverTrigger({ ...props }: PopoverPrimitive.Trigger.Props) {
  return <PopoverPrimitive.Trigger data-slot="popover-trigger" {...props} />
}

const PopoverPortal = PopoverPrimitive.Portal

function PopoverContent(props: React.ComponentProps<typeof PopoverPanel>) {
  return (
    <PopoverPortal>
      <PopoverPanel {...props} />
    </PopoverPortal>
  )
}

function PopoverPanel({
  className,
  align = "center",
  alignOffset = 0,
  side = "bottom",
  sideOffset = 4,
  ...props
}: PopoverPrimitive.Popup.Props &
  Pick<
    PopoverPrimitive.Positioner.Props,
    "align" | "alignOffset" | "side" | "sideOffset"
  >) {
  return (
    <PopoverPrimitive.Positioner
      align={align}
      alignOffset={alignOffset}
      side={side}
      sideOffset={sideOffset}
      collisionPadding={12}
      className="isolate z-55"
    >
      <PopoverPrimitive.Popup
        data-slot="popover-content"
        className={cn(
          "z-55 flex max-h-(--available-height) w-72 max-w-[calc(100vw-1rem)] origin-(--transform-origin) flex-col gap-2.5 overflow-y-auto overscroll-contain rounded-lg bg-popover p-2.5 text-sm text-popover-foreground shadow-lg ring-1 ring-foreground/10 outline-hidden transition-[opacity,translate,scale,transform] duration-(--motion-fast) ease-(--motion-ease-enter) data-starting-style:opacity-0 data-starting-style:scale-[0.96] data-[side=bottom]:data-starting-style:-translate-y-1 data-[side=top]:data-starting-style:translate-y-1 data-[side=left]:data-starting-style:translate-x-1 data-[side=right]:data-starting-style:-translate-x-1 data-[side=inline-start]:data-starting-style:translate-x-1 data-[side=inline-end]:data-starting-style:-translate-x-1 data-ending-style:opacity-0 data-ending-style:scale-[0.98] data-ending-style:overflow-hidden data-ending-style:duration-(--motion-instant) data-ending-style:ease-(--motion-ease-exit)",
          className
        )}
        {...props}
      />
    </PopoverPrimitive.Positioner>
  )
}

function PopoverHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="popover-header"
      className={cn("flex flex-col gap-0.5 text-sm", className)}
      {...props}
    />
  )
}

function PopoverTitle({ className, ...props }: PopoverPrimitive.Title.Props) {
  return (
    <PopoverPrimitive.Title
      data-slot="popover-title"
      className={cn("font-medium", className)}
      {...props}
    />
  )
}

function PopoverDescription({
  className,
  ...props
}: PopoverPrimitive.Description.Props) {
  return (
    <PopoverPrimitive.Description
      data-slot="popover-description"
      className={cn("text-muted-foreground", className)}
      {...props}
    />
  )
}

export {
  Popover,
  PopoverContent,
  PopoverPanel,
  PopoverPortal,
  PopoverDescription,
  PopoverHeader,
  PopoverTitle,
  PopoverTrigger,
}
