import type * as React from "react"
import { Separator as SeparatorPrimitive } from "@base-ui/react/separator"
import { cn } from "cn"

function Separator({
  className,
  orientation = "horizontal",
  ...props
}: SeparatorPrimitive.Props) {
  const sharedClass = cn(
    "shrink-0 bg-border data-horizontal:h-px data-horizontal:w-full data-vertical:w-px data-vertical:self-stretch",
    className
  )
  if (props.role === "none" || props.role === "presentation") {
    const { render: _render, ...divProps } = props
    return (
      <div
        data-slot="separator"
        data-orientation={orientation}
        className={sharedClass}
        {...(divProps as React.ComponentProps<"div">)}
      />
    )
  }
  return (
    <SeparatorPrimitive
      data-slot="separator"
      orientation={orientation}
      className={sharedClass}
      {...props}
    />
  )
}

export { Separator }
