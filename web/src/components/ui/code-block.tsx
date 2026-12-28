import * as React from "react"
import { cn } from "cn"
import { CheckIcon, CopyIcon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { toast } from "@/components/ui/toast"

const JSON_HIGHLIGHT_LIMIT = 40_000
const JSON_TOKEN_RE =
  /("(?:\\u[0-9a-fA-F]{4}|\\[^u]|[^\\"])*")(\s*:)?|\b(true|false)\b|\b(null)\b|(-?\d+(?:\.\d*)?(?:[eE][+-]?\d+)?)|[{}[\],:]/g

function highlightJsonText(source: string) {
  if (source.length > JSON_HIGHLIGHT_LIMIT) return source
  const out: React.ReactNode[] = []
  let last = 0
  const token = (className: string, value: string) => {
    out.push(<span key={out.length} className={className}>{value}</span>)
  }
  for (const match of source.matchAll(JSON_TOKEN_RE)) {
    if (match.index > last) out.push(source.slice(last, match.index))
    const [full, str, colon, bool, nil, num] = match
    if (str && colon) {
      token("code-tok-key", str)
      token("code-tok-punct", colon)
    } else if (str) token("code-tok-str", str)
    else if (bool) token("code-tok-bool", bool)
    else if (nil) token("code-tok-null", nil)
    else if (num) token("code-tok-num", num)
    else token("code-tok-punct", full)
    last = match.index + full.length
  }
  if (last < source.length) out.push(source.slice(last))
  return out
}

export function CodeBlockCopyButton({
  value,
  label = "复制",
  copiedLabel = "已复制",
}: {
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
    if (state === "idle") return
    const timeout = setTimeout(() => setState("idle"), state === "error" ? 5000 : 2000)
    return () => clearTimeout(timeout)
  }, [state])

  async function copy() {
    const current = ++request.current
    setState("idle")
    try {
      await navigator.clipboard.writeText(value)
    } catch {
      if (current === request.current) setState("error")
      return
    }
    if (current !== request.current) return
    setState("success")
    toast.add({
      title: copiedLabel === "已复制" ? "已复制到剪贴板" : copiedLabel,
      type: "success",
      timeout: 1400,
    })
  }

  return (
    <>
      <Button
        type="button"
        data-slot="code-block-copy-button"
        data-copied={copied || undefined}
        data-copy-state={state}
        variant="ghost"
        size="icon-xs"
        aria-label={copied ? copiedLabel : label}
        onClick={copy}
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

export function CodeBlock({
  title,
  value,
  displayValue = value,
  language,
  maxHeight,
  className,
  actions,
}: {
  title: string
  value: string
  displayValue?: string
  language?: "json" | "text"
  maxHeight?: string
  className?: string
  actions?: React.ReactNode
}) {
  const content = React.useMemo(
    () => language === "json"
      ? <span className="min-w-0">{highlightJsonText(displayValue)}</span>
      : displayValue,
    [displayValue, language]
  )
  return (
    <div
      data-slot="code-block"
      data-variant="default"
      data-size="sm"
      className={cn(
        "relative flex w-full min-w-0 flex-col overflow-hidden rounded-lg border border-input bg-muted/35 text-xs text-foreground dark:bg-input/30",
        "has-[>[data-slot=code-block-content]:focus-visible]:border-ring has-[>[data-slot=code-block-content]:focus-visible]:ring-3 has-[>[data-slot=code-block-content]:focus-visible]:ring-ring",
        className
      )}
    >
      <div
        data-slot="code-block-header"
        className="flex min-w-0 shrink-0 items-center gap-2 px-2.5 pt-2 text-muted-foreground"
      >
        <div
          data-slot="code-block-title"
          className="min-w-0 truncate font-sans text-xs font-medium text-foreground"
        >
          {title}
        </div>
        <div data-slot="code-block-actions" className="-my-1 ms-auto -me-1.5 flex shrink-0 items-center gap-1">
          {actions}
          <CodeBlockCopyButton value={value} />
        </div>
      </div>
      <pre
        data-slot="code-block-content"
        data-wrap
        dir="ltr"
        tabIndex={0}
        className={cn(
          "min-h-0 min-w-0 scroll-fade-x scroll-fade-y overflow-auto px-2.5 pt-1.5 pb-2 text-start font-mono leading-relaxed wrap-break-word whitespace-pre-wrap outline-none",
          maxHeight
        )}
      >
        <code data-slot="code-block-code" className="grid min-h-lh min-w-0 content-start wrap-anywhere">
          {content}
        </code>
      </pre>
    </div>
  )
}
