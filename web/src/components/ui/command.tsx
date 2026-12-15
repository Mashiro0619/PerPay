"use client"

import * as React from "react"
import { Command as CommandPrimitive } from "cmdk"
import { cn } from "cn"

import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog"
import {
  InputGroup,
  InputGroupAddon,
} from "@/components/ui/input-group"
import { SearchIcon, CheckIcon, Loader2Icon, XIcon } from "lucide-react"

function Command({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive>) {
  return (
    <CommandPrimitive
      data-slot="command"
      className={cn(
        "flex size-full flex-col overflow-hidden rounded-xl! bg-popover p-1 text-popover-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandDialog({
  title = "Command Palette",
  description = "Search for a command to run...",
  children,
  className,
  showCloseButton = false,
  ...props
}: Omit<React.ComponentProps<typeof Dialog>, "children"> & {
  title?: string
  description?: string
  className?: string
  showCloseButton?: boolean
  children: React.ReactNode
}) {
  return (
    <Dialog {...props}>
      <DialogContent
        className={cn(
          "group/command-dialog max-md:inset-0 max-md:top-0 max-md:left-0 max-md:flex max-md:h-dvh max-md:max-h-dvh max-md:w-full max-md:max-w-none max-md:translate-x-0 max-md:translate-y-0 max-md:flex-col max-md:rounded-none! max-md:ring-0 max-md:pt-[env(safe-area-inset-top)] max-md:pb-[env(safe-area-inset-bottom)] [&>[data-slot=dialog-close]]:max-md:top-[calc(0.625rem+env(safe-area-inset-top))] [&>[data-slot=dialog-close]]:max-md:right-2 overflow-hidden p-0 data-starting-style:translate-y-2 data-starting-style:scale-100 data-ending-style:translate-y-1 data-ending-style:scale-100 md:top-[16%] md:max-h-[calc(84dvh-1rem)] md:max-w-[540px] md:translate-y-0 md:rounded-xl! data-starting-style:md:-translate-y-2 data-starting-style:md:scale-[0.97] data-ending-style:md:-translate-y-1 data-ending-style:md:scale-[0.98]",
          className
        )}
        showCloseButton={showCloseButton}
      >
        <DialogHeader className="sr-only">
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{description}</DialogDescription>
        </DialogHeader>
        {children}
      </DialogContent>
    </Dialog>
  )
}

function CommandInput({
  className,
  variant = "default",
  loading = false,
  onClear,
  value,
  ref: forwardedRef,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Input> & {
  variant?: "default" | "flush"
  loading?: boolean
  onClear?: () => void
}) {
  const inputRef = React.useRef<HTMLInputElement | null>(null)
  const assignRef = (node: HTMLInputElement | null) => {
    inputRef.current = node
    if (typeof forwardedRef === "function") {
      forwardedRef(node)
    } else if (forwardedRef) {
      forwardedRef.current = node
    }
  }

  if (variant === "flush") {
    const showClear = Boolean(onClear && typeof value === "string" && value.length > 0)
    return (
      <div
        data-slot="command-input-wrapper"
        className="flex h-9 items-center gap-2 border-b border-border/70 px-2.5 transition-colors focus-within:border-foreground/25"
      >
        <span className="flex size-5 shrink-0 items-center justify-center text-muted-foreground/75">
          {loading ? (
            <Loader2Icon className="size-3.5 animate-spin" aria-hidden="true" />
          ) : (
            <SearchIcon className="size-3.5" aria-hidden="true" />
          )}
        </span>
        <CommandPrimitive.Input
          ref={assignRef}
          data-slot="command-input"
          value={value}
          className={cn(
            "w-full bg-transparent text-base outline-hidden placeholder:text-muted-foreground/70 disabled:cursor-not-allowed disabled:opacity-50 md:text-[13px]",
            className
          )}
          {...props}
        />
        {showClear && (
          <button
            type="button"
            aria-label="清空搜索"
            onClick={() => {
              onClear?.()
              inputRef.current?.focus()
            }}
            className="flex size-5 shrink-0 items-center justify-center rounded-sm text-muted-foreground/75 transition-colors hover:bg-muted hover:text-foreground focus-visible:outline-2 focus-visible:outline-ring"
          >
            <XIcon className="size-3" aria-hidden="true" />
          </button>
        )}
      </div>
    )
  }

  return (
    <div
      data-slot="command-input-wrapper"
      className="p-2 pb-1.5 max-md:border-b md:p-1.5 md:pb-0 group-has-data-[slot=dialog-close]/command-dialog:pr-12"
    >
      <InputGroup className="rounded-lg! border-input/30 bg-input/30 shadow-none! *:data-[slot=input-group-addon]:pl-2!">
        <CommandPrimitive.Input
          ref={assignRef}
          data-slot="command-input"
          value={value}
          className={cn(
            "w-full text-base outline-hidden disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
            className
          )}
          {...props}
        />
        <InputGroupAddon>
          <SearchIcon className="size-4 shrink-0 opacity-50" />
        </InputGroupAddon>
      </InputGroup>
    </div>
  )
}

function CommandList({
  className,
  "aria-label": ariaLabel = "搜索结果",
  ...props
}: React.ComponentProps<typeof CommandPrimitive.List>) {
  return (
    <CommandPrimitive.List
      data-slot="command-list"
      aria-label={ariaLabel}
      className={cn(
        "no-scrollbar max-h-72 scroll-py-2 overflow-x-hidden overflow-y-auto overscroll-contain pb-1.5 outline-none",
        className
      )}
      {...props}
    />
  )
}

function CommandEmpty({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Empty>) {
  return (
    <CommandPrimitive.Empty
      data-slot="command-empty"
      className={cn("py-6 text-center text-sm", className)}
      {...props}
    />
  )
}

function CommandGroup({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Group>) {
  return (
    <CommandPrimitive.Group
      data-slot="command-group"
      className={cn(
        "overflow-hidden p-1 text-foreground **:[[cmdk-group-heading]]:px-2 **:[[cmdk-group-heading]]:py-1.5 **:[[cmdk-group-heading]]:text-xs **:[[cmdk-group-heading]]:font-medium **:[[cmdk-group-heading]]:text-muted-foreground",
        className
      )}
      {...props}
    />
  )
}

function CommandSeparator({
  className,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Separator>) {
  return (
    <CommandPrimitive.Separator
      data-slot="command-separator"
      role="presentation"
      aria-hidden="true"
      className={cn("-mx-1 h-px bg-border", className)}
      {...props}
    />
  )
}

function CommandItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof CommandPrimitive.Item>) {
  return (
    <CommandPrimitive.Item
      data-slot="command-item"
      className={cn(
        "group/command-item relative flex cursor-default items-center gap-2 rounded-sm px-2 py-1.5 text-sm outline-hidden select-none transition-colors duration-(--motion-instant) max-md:px-2.5 in-data-[slot=dialog-content]:rounded-lg! data-[disabled=true]:pointer-events-none data-[disabled=true]:opacity-50 data-selected:bg-muted data-selected:text-foreground [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4 data-selected:*:[svg]:text-foreground",
        className
      )}
      {...props}
    >
      {children}
      <CheckIcon className="ml-auto hidden size-3.5 shrink-0 text-foreground opacity-0 group-has-data-[slot=command-shortcut]/command-item:hidden group-data-[checked=false]/command-item:block group-data-[checked=true]/command-item:block group-data-[checked=true]/command-item:opacity-100" />
    </CommandPrimitive.Item>
  )
}

function CommandShortcut({
  className,
  ...props
}: React.ComponentProps<"span">) {
  return (
    <span
      data-slot="command-shortcut"
      className={cn(
        "ml-auto text-xs tracking-widest text-muted-foreground group-data-selected/command-item:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Command,
  CommandDialog,
  CommandInput,
  CommandList,
  CommandEmpty,
  CommandGroup,
  CommandItem,
  CommandShortcut,
  CommandSeparator,
}
