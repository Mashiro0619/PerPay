import { Tooltip, TooltipContent, TooltipTrigger } from "@/components/ui/tooltip";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Check, Copy } from "lucide-react";
import { Button } from "@/components/ui/button";
import { InputGroupButton } from "@/components/ui/input-group";
import { Textarea } from "@/components/ui/textarea";
import { toast } from "@/components/ui/toast";
import { cn } from "@/lib/utils";
export function CopyValue({
  value,
  label,
  secret = false,
  tooltip = false,
  buttonOnly = false,
  inputGroup = false,
  size = "icon-sm",
}: {
  value: string;
  label?: string;
  secret?: boolean;
  tooltip?: boolean;
  buttonOnly?: boolean;
  inputGroup?: boolean;
  size?: "icon-sm" | "icon-xs";
}) {
  const [state, setState] = useState<"idle" | "success" | "error">("idle");
  const [announceTick, setAnnounceTick] = useState(0);
  const request = useRef(0);
  const toastId = useId();
  const copied = state === "success";
  const failed = state === "error";
  const actionLabel = label ?? "复制内容";
  const toastSuccessLabel = actionLabel.startsWith("复制")
    ? `已${actionLabel}`
    : `已复制${actionLabel}`;
  useLayoutEffect(() => {
    setState("idle");
    setAnnounceTick(0);
    return () => { request.current++; };
  }, [value]);
  useEffect(() => {
    if (state === "idle") return;
    const timer = window.setTimeout(() => setState("idle"), state === "error" ? 5000 : 2000);
    return () => window.clearTimeout(timer);
  }, [state, announceTick]);
  const block = secret || /[\r\n]/.test(value);
  const copy = () => {
    const current = ++request.current;
    if (!navigator.clipboard?.writeText) {
      setState("error");
      setAnnounceTick((tick) => tick + 1);
      toast.add({
        id: toastId,
        title: "复制失败，请选中文本手动复制",
        type: "error",
        timeout: 4000,
      });
      return;
    }
    setState("idle");
    void navigator.clipboard
      .writeText(value)
      .then(() => {
        if (current === request.current) {
          setState("success");
          setAnnounceTick((tick) => tick + 1);
          toast.add({
            id: toastId,
            title: toastSuccessLabel,
            type: "success",
            timeout: 2200,
          });
        }
      })
      .catch(() => {
        if (current === request.current) {
          setState("error");
          setAnnounceTick((tick) => tick + 1);
          toast.add({
            id: toastId,
            title: "复制失败，请选中文本手动复制",
            type: "error",
            timeout: 4000,
          });
        }
      });
  };
  // Toggle a trailing NBSP on repeated copies so VoiceOver re-announces identical status text.
  const repeatSuffix = announceTick > 0 && announceTick % 2 === 0 ? "\u00A0" : "";
  const statusMessage = failed
    ? `复制失败，请选中文本手动复制。${repeatSuffix}`
    : copied
      ? `已复制${repeatSuffix}`
      : "";
  const button = inputGroup ? (
    <InputGroupButton
      size={size === "icon-sm" ? "icon-xs" : size}
      type="button"
      data-copy-state={state}
      aria-label={label ?? "复制内容"}
      title={tooltip ? undefined : label ?? "复制内容"}
      onClick={copy}
    >
      {copied ? <Check data-copy-feedback aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </InputGroupButton>
  ) : (
    <Button
      variant="ghost"
      size={size}
      type="button"
      data-copy-state={state}
      aria-label={label ?? "复制内容"}
      title={tooltip ? undefined : label ?? "复制内容"}
      onClick={copy}
    >
      {copied ? <Check data-copy-feedback aria-hidden="true" /> : <Copy aria-hidden="true" />}
    </Button>
  );
  const action = tooltip ? (
    <Tooltip>
      <TooltipTrigger render={button} />
      <TooltipContent>
        {copied ? "已复制" : failed ? "复制失败，请手动复制" : label ?? "复制内容"}
      </TooltipContent>
    </Tooltip>
  ) : button;
  return (
    <div className="relative flex min-w-0 flex-wrap items-center gap-1">
      {buttonOnly ? action : block ? (
        <div className="flex w-full flex-col gap-2">
          <div className="flex justify-end">{action}</div>
          <Textarea
            readOnly
            value={value}
            rows={8}
            className="max-h-[min(16rem,40dvh)] resize-y overflow-y-auto"
            aria-label={secret ? "密钥内容" : "可复制内容"}
            spellCheck={false}
          />
        </div>
      ) : (
        <Tooltip>
          <TooltipTrigger
            render={
              <Button
                variant="ghost"
                type="button"
                data-copy-text=""
                data-copy-state={state}
                onClick={(event) => {
                  event.stopPropagation();
                  if (event.detail !== 0) {
                    const selection =
                      typeof window !== "undefined" ? window.getSelection?.() : null;
                    if (
                      selection &&
                      selection.type === "Range" &&
                      selection.toString().length > 0 &&
                      ((selection.anchorNode && event.currentTarget.contains(selection.anchorNode)) ||
                        (selection.focusNode && event.currentTarget.contains(selection.focusNode)))
                    ) {
                      return;
                    }
                  }
                  copy();
                }}
                className={cn(
                  "-ml-1 inline-flex h-auto min-h-6 min-w-0 max-w-[calc(100%+0.25rem)] shrink cursor-pointer select-text justify-start rounded-sm border-0 px-1 py-0.5 text-left text-[length:inherit] leading-[inherit] font-normal tracking-[inherit] whitespace-normal text-inherit transition-[color,background-color,box-shadow] hover:bg-muted/75 hover:text-foreground hover:underline hover:decoration-dashed hover:decoration-muted-foreground/60 hover:underline-offset-4 focus-visible:ring-inset active:scale-100! active:bg-muted",
                  copied &&
                    "bg-emerald-500/12 text-emerald-800 ring-1 ring-inset ring-emerald-500/25 hover:bg-emerald-500/15 hover:text-emerald-800 hover:no-underline dark:text-emerald-400 dark:hover:text-emerald-400",
                  failed &&
                    "bg-destructive/10 text-danger-foreground ring-1 ring-inset ring-destructive/25 hover:bg-destructive/15 hover:text-danger-foreground hover:no-underline dark:text-red-300 dark:hover:text-red-300",
                )}
              />
            }
          >
            <span className="min-w-0 break-all">{value}</span>
            <span className="sr-only">，点击{actionLabel}</span>
          </TooltipTrigger>
          <TooltipContent>
            {copied ? "已复制" : failed ? "复制失败，请手动复制" : `点击${actionLabel}`}
          </TooltipContent>
        </Tooltip>
      )}
      <span
        role="status"
        className={failed ? "text-sm text-destructive" : "sr-only"}
      >
        {statusMessage}
      </span>
    </div>
  );
}
