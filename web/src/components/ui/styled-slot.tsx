import type { JSX } from "react"
import { cn } from "cn"

type HtmlTag = keyof HTMLElementTagNameMap & keyof JSX.IntrinsicElements

// Native elements with fixed styles. Forward every prop, including ref, and
// let the caller override both data-slot and the default classes.
export function styledSlot<T extends HtmlTag>(
  tag: T,
  slot: string,
  classes: string
): (props: JSX.IntrinsicElements[T]) => JSX.Element
/* @__NO_SIDE_EFFECTS__ */
export function styledSlot(Tag: HtmlTag, slot: string, classes: string) {
  function Slot({ className, ...props }: { className?: string }) {
    return <Tag data-slot={slot} className={cn(classes, className)} {...props} />
  }
  Slot.displayName = slot
  return Slot
}
