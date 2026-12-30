import { Collapsible as CollapsiblePrimitive } from "@base-ui/react/collapsible"
import { primitiveSlot } from "./styled-slot"

function Collapsible({ ...props }: CollapsiblePrimitive.Root.Props) {
  return <CollapsiblePrimitive.Root data-slot="collapsible" {...props} />
}

function CollapsibleTrigger({ ...props }: CollapsiblePrimitive.Trigger.Props) {
  return (
    <CollapsiblePrimitive.Trigger data-slot="collapsible-trigger" {...props} />
  )
}

const CollapsibleContent = primitiveSlot<CollapsiblePrimitive.Panel.Props>(
  () => CollapsiblePrimitive.Panel,
  "collapsible-content",
  "h-(--collapsible-panel-height) overflow-hidden transition-[height,opacity] duration-(--motion-base) ease-(--motion-ease-move) data-starting-style:h-0 data-starting-style:opacity-0 data-ending-style:h-0 data-ending-style:opacity-0 data-ending-style:duration-(--motion-fast)"
)

export { Collapsible, CollapsibleTrigger, CollapsibleContent }
