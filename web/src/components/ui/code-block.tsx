import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { cn } from "cn"
import { CheckIcon, CopyIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"

const JSON_TOKEN_RE =
  /("(?:\\u[0-9a-fA-F]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false)\b|\b(null)\b|(-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)|([{}[\],:])/g

function highlightJsonText(source: string): React.ReactNode {
  // Guard very large payloads so main-thread rendering remains instantaneous.
  if (source.length > 40_000) return source
  const out: React.ReactNode[] = []
  let last = 0
  let match: RegExpExecArray | null
  let key = 0
  JSON_TOKEN_RE.lastIndex = 0
  while ((match = JSON_TOKEN_RE.exec(source)) !== null) {
    if (match.index > last) out.push(source.slice(last, match.index))
    const [full, str, colon, bool, nil, num, punct] = match
    if (str !== undefined) {
      if (colon !== undefined) {
        out.push(
          <span key={key++} className="code-tok-key">
            {str}
          </span>
        )
        out.push(
          <span key={key++} className="code-tok-punct">
            {colon}
          </span>
        )
      } else {
        out.push(
          <span key={key++} className="code-tok-str">
            {str}
          </span>
        )
      }
    } else if (bool !== undefined) {
      out.push(
        <span key={key++} className="code-tok-bool">
          {bool}
        </span>
      )
    } else if (nil !== undefined) {
      out.push(
        <span key={key++} className="code-tok-null">
          {nil}
        </span>
      )
    } else if (num !== undefined) {
      out.push(
        <span key={key++} className="code-tok-num">
          {num}
        </span>
      )
    } else if (punct !== undefined) {
      out.push(
        <span key={key++} className="code-tok-punct">
          {punct}
        </span>
      )
    } else {
      out.push(full)
    }
    last = match.index + full.length
  }
  if (last < source.length) out.push(source.slice(last))
  return out
}

const codeBlockVariants = cva(
  "group/code-block relative flex w-full min-w-0 flex-col overflow-hidden rounded-lg text-sm has-[>[data-slot=code-block-content]:focus-visible]:ring-3 has-[>[data-slot=code-block-content]:focus-visible]:ring-ring data-[size=sm]:text-xs",
  {
    variants: {
      variant: {
        default:
          "border border-input bg-muted/35 text-foreground has-[>[data-slot=code-block-content]:focus-visible]:border-ring dark:bg-input/30",
        destructive:
          "border border-destructive/30 text-destructive dark:border-destructive/40",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function CodeBlock({
  className,
  variant = "default",
  size = "default",
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof codeBlockVariants> & { size?: "default" | "sm" }) {
  return (
    <div
      data-slot="code-block"
      data-variant={variant}
      data-size={size}
      className={cn(codeBlockVariants({ variant }), className)}
      {...props}
    />
  )
}

function CodeBlockHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-header"
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-2 px-3 pt-2.5 text-muted-foreground group-data-[size=sm]/code-block:px-2.5 group-data-[size=sm]/code-block:pt-2 group-data-[variant=destructive]/code-block:text-destructive *:has-[>[data-slot=code-block-title]]:min-w-0",
        className
      )}
      {...props}
    />
  )
}

function CodeBlockTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-title"
      className={cn(
        "min-w-0 truncate font-sans text-sm font-medium text-foreground group-data-[size=sm]/code-block:text-xs group-data-[variant=destructive]/code-block:text-destructive [&_svg]:pointer-events-none [&_svg]:inline-block [&_svg]:align-middle [&_svg:not([class*='size-'])]:size-3.5 *:[svg]:me-1.5",
        className
      )}
      {...props}
    />
  )
}

function CodeBlockActions({
  className,
  ...props
}: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-actions"
      className={cn(
        "-my-1 ms-auto -me-1.5 flex shrink-0 items-center gap-1 [[data-slot=code-block]>&]:absolute [[data-slot=code-block]>&]:end-2 [[data-slot=code-block]>&]:top-2 [[data-slot=code-block]>&]:z-10 [[data-slot=code-block]>&]:m-0 [[data-slot=code-block]>&]:opacity-0 [[data-slot=code-block]>&]:transition-opacity [[data-slot=code-block]>&]:group-focus-within/code-block:opacity-100 [[data-slot=code-block]>&]:group-hover/code-block:opacity-100 group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:end-1.5 group-data-[size=sm]/code-block:[[data-slot=code-block]>&]:top-1.5 [[data-slot=code-block]>&]:pointer-coarse:opacity-100 [[data-slot=code-block]>&]:*:[button]:bg-background [[data-slot=code-block]>&]:*:[button]:ring-1 [[data-slot=code-block]>&]:*:[button]:ring-foreground/10",
        className
      )}
      {...props}
    />
  )
}

function CodeBlockCopyButton({
  value,
  label = "复制",
  copiedLabel = "已复制",
  variant = "ghost",
  size = "icon-xs",
  className,
  onClick,
  ...props
}: React.ComponentProps<typeof Button> & {
  value: string
  label?: string
  copiedLabel?: string
}) {
  const [state, setState] = React.useState<"idle" | "success" | "error">("idle")
  const request = React.useRef(0)
  const copied = state === "success"
  const failed = state === "error"

  React.useLayoutEffect(() => {
    setState("idle")
    return () => {
      request.current++
    }
  }, [value])

  React.useEffect(() => {
    if (state === "idle") {
      return
    }

    const timeout = setTimeout(() => setState("idle"), failed ? 5000 : 2000)
    return () => clearTimeout(timeout)
  }, [state, failed])

  return (
    <>
      <Button
        type="button"
        data-slot="code-block-copy-button"
        data-copied={copied || undefined}
        data-copy-state={state}
        variant={variant}
        size={size}
        aria-label={copied ? copiedLabel : label}
        className={cn(className)}
        onClick={(event) => {
          onClick?.(event)
          const current = ++request.current
          if (!navigator.clipboard) {
            setState("error")
            return
          }
          setState("idle")
          navigator.clipboard
            .writeText(value)
            .then(() => {
              if (current === request.current) {
                setState("success")
                toast.add({
                  title: copiedLabel === "已复制" ? "已复制到剪贴板" : copiedLabel,
                  type: "success",
                  timeout: 1400,
                })
              }
            })
            .catch(() => {
              if (current === request.current) setState("error")
            })
        }}
        {...props}
      >
        {copied ? (
          <CheckIcon data-copy-feedback aria-hidden="true" />
        ) : (
          <CopyIcon aria-hidden="true" />
        )}
      </Button>
      <span
        role="status"
        className={
          failed
            ? "max-w-[11rem] text-xs leading-tight whitespace-normal text-destructive"
            : "sr-only"
        }
      >
        {failed ? "复制失败，请选中文本手动复制。" : copied ? copiedLabel : ""}
      </span>
    </>
  )
}

function CodeBlockContent({
  className,
  children,
  wrap = false,
  lineNumbers = false,
  language,
  ...props
}: Omit<React.ComponentProps<"pre">, "style"> & {
  wrap?: boolean
  lineNumbers?: boolean
  language?: "json" | "text"
}) {
  const isJson = language === "json"
  return (
    <pre
      data-slot="code-block-content"
      data-wrap={wrap || undefined}
      data-numbered={lineNumbers || undefined}
      dir="ltr"
      tabIndex={0}
      className={cn(
        "min-h-0 min-w-0 scroll-fade-x overflow-auto px-3 py-3 text-start font-mono leading-relaxed outline-none group-has-data-[slot=code-block-footer]/code-block:pb-2 group-has-data-[slot=code-block-header]/code-block:pt-2 group-data-[size=sm]/code-block:px-2.5 group-data-[size=sm]/code-block:py-2 group-data-[size=sm]/code-block:group-has-data-[slot=code-block-header]/code-block:pt-1.5 data-numbered:[counter-reset:line_0] data-wrap:scroll-fade-y data-wrap:wrap-break-word data-wrap:whitespace-pre-wrap",
        className
      )}
      {...props}
    >
      <code
        data-slot="code-block-code"
        className="grid min-h-lh min-w-max content-start in-data-numbered:grid-cols-[auto_1fr] in-data-wrap:min-w-0 in-data-wrap:wrap-anywhere"
      >
        {lineNumbers && typeof children === "string"
          ? children
              .replace(/\n$/, "")
              .split("\n")
              .map((line, index) => (
                <CodeBlockLine key={index}>
                  {isJson ? highlightJsonText(line) : line}
                </CodeBlockLine>
              ))
          : isJson && typeof children === "string"
            ? <span className="min-w-0">{highlightJsonText(children)}</span>
            : children}
      </code>
    </pre>
  )
}

const codeBlockLineVariants = cva(
  "relative -mx-3 block min-h-lh px-3 group-data-[size=sm]/code-block:-mx-2.5 group-data-[size=sm]/code-block:px-2.5 before:min-w-6 before:text-end before:text-muted-foreground after:absolute after:start-1 after:top-0 after:text-muted-foreground after:select-none in-data-numbered:col-span-2 in-data-numbered:grid in-data-numbered:grid-cols-subgrid in-data-numbered:gap-x-3 in-data-numbered:[counter-increment:line] in-data-numbered:before:content-[counter(line)] in-data-numbered:before:select-none in-data-numbered:supports-[content:counter(line)_/_'']:before:content-[counter(line)_/_'']",
  {
    variants: {
      variant: {
        default: "",
        added: "bg-muted after:content-['+']",
        removed: "bg-destructive/10 after:text-destructive after:content-['−']",
        highlighted: "bg-muted",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function CodeBlockLine({
  className,
  variant = "default",
  children,
  ...props
}: React.ComponentProps<"span"> & VariantProps<typeof codeBlockLineVariants>) {
  const empty =
    children === undefined ||
    children === null ||
    children === "" ||
    (Array.isArray(children) && children.length === 0)

  return (
    <span
      data-slot="code-block-line"
      data-variant={variant}
      className={cn(codeBlockLineVariants({ variant }), className)}
      {...props}
    >
      <span data-slot="code-block-line-content" className="min-w-0">
        {empty ? "\n" : children}
      </span>
    </span>
  )
}

function CodeBlockFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="code-block-footer"
      className={cn(
        "flex min-w-0 shrink-0 items-center gap-2 px-3 pb-3 text-muted-foreground group-data-[size=sm]/code-block:px-2.5 group-data-[size=sm]/code-block:pb-2.5",
        className
      )}
      {...props}
    />
  )
}

export {
  CodeBlock,
  CodeBlockHeader,
  CodeBlockTitle,
  CodeBlockActions,
  CodeBlockCopyButton,
  CodeBlockContent,
  CodeBlockLine,
  CodeBlockFooter,
}
