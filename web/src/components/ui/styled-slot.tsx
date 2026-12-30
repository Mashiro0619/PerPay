import type { JSX, JSXElementConstructor } from "react"
import { cn, type ClassValue } from "cn"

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

// Resolve the primitive inside the factory so unused slots don't pull other
// Base UI components into a page's bundle.
/* @__NO_SIDE_EFFECTS__ */
export function primitiveSlot<P extends object>(
  resolve: () => JSXElementConstructor<P>,
  slot: string,
  ...classes: [string, ...string[]]
): (props: P) => JSX.Element {
  const Component = resolve()
  function Slot(props: P & { className?: ClassValue }) {
    return <Component data-slot={slot} {...props} className={cn(classes, props.className)} />
  }
  Slot.displayName = slot
  return Slot
}
