import { useCallback, useLayoutEffect, useRef, useState } from "react";
import { toast } from "@/components/ui/toast";

const timing = {
  text: { toastMs: 1500, feedbackMs: 1600 },
  code: { toastMs: 1400, feedbackMs: 2000 },
  menu: { toastMs: undefined, feedbackMs: 5000 },
};

// The clipboard is shared. Only the last button pressed may report success.
let clearCurrent: (() => void) | null = null;

export function useClipboardCopy(mode: keyof typeof timing, value?: string | null) {
  const [state, setState] = useState<"idle" | "success" | "error">("idle");
  const owner = useRef<(() => void) | null>(null);

  useLayoutEffect(() => () => owner.current?.(), [value]);

  const copy = useCallback(async (title: string, text = value) => {
    if (text == null) return;
    clearCurrent?.();
    let timer: number | undefined;
    let notice: string | undefined;
    function clear() {
      if (clearCurrent !== clear) return;
      owner.current = clearCurrent = null;
      window.removeEventListener("pagehide", clear);
      window.removeEventListener("perpay:session-expired", clear);
      window.clearTimeout(timer);
      if (notice) toast.close(notice);
      setState("idle");
    }
    owner.current = clearCurrent = clear;
    window.addEventListener("pagehide", clear);
    window.addEventListener("perpay:session-expired", clear);

    function failed(unavailable: boolean) {
      if (clearCurrent !== clear) return;
      if (mode === "code") {
        setState("error");
        timer = window.setTimeout(clear, 5000);
      } else {
        clear();
        if (mode === "menu") {
          toast.add({ title: unavailable ? "当前浏览器不支持剪贴板复制" : "复制失败", type: "warning" });
          return;
        }
        toast.add(unavailable
          ? { title: "无法访问剪贴板，请手动复制", type: "warning" }
          : { title: "复制失败，请手动选中复制", type: "error" });
      }
    }

    try {
      if (!navigator.clipboard?.writeText) return failed(true);
      await navigator.clipboard.writeText(text);
    } catch {
      return failed(false);
    }
    if (clearCurrent !== clear) return;
    if (mode !== "menu") setState("success");
    notice = toast.add({ title, type: "success", timeout: timing[mode].toastMs });
    timer = window.setTimeout(() => {
      notice = undefined; // The toast provider owns expiry, including pauses on hover.
      clear();
    }, timing[mode].feedbackMs);
  }, [mode, value]);

  return { state, copy };
}
