import {
  useCallback,
  useEffect,
  useRef,
  useState,
  type RefObject,
} from "react";
import { isSameOriginUrl } from "@/lib/origin";
import {
  getCheckoutMessages,
  type CheckoutMessages,
} from "../../../src/shared/checkout-i18n";

const DEFAULT_QR_MESSAGES = getCheckoutMessages("zh-CN").qr;

export function useQrDownload(
  image: RefObject<HTMLImageElement | null>,
  available: boolean,
  systemName = "PerPay",
  qrMessages: CheckoutMessages["qr"] = DEFAULT_QR_MESSAGES,
  logoOverlay?: {
    readonly enabled: boolean;
    readonly image: RefObject<HTMLImageElement | null>;
  },
) {
  const [busy, setBusy] = useState(false),
    [copying, setCopying] = useState(false),
    [copied, setCopied] = useState(false),
    [message, setMessage] = useState("");
  const generation = useRef(0),
    canvas = useRef<HTMLCanvasElement | null>(null),
    url = useRef<string | null>(null),
    timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    copiedTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined),
    messageTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const allowed = useRef(available);
  allowed.current = available;
  const resetWork = useCallback(() => {
    generation.current++;
    if (canvas.current) {
      canvas.current.width = 0;
      canvas.current.height = 0;
      canvas.current = null;
    }
    if (url.current) URL.revokeObjectURL(url.current);
    url.current = null;
    clearTimeout(timer.current);
    clearTimeout(copiedTimer.current);
    clearTimeout(messageTimer.current);
    setBusy(false);
    setCopying(false);
    setCopied(false);
  }, []);
  const cancel = useCallback(() => {
    resetWork();
    setMessage("");
  }, [resetWork]);
  const clearMessage = useCallback(() => {
    clearTimeout(messageTimer.current);
    setMessage("");
  }, []);
  useEffect(() => {
    if (!available) cancel();
  }, [available, cancel]);
  useEffect(() => {
    const hidden = () => {
      if (document.hidden) cancel();
    };
    document.addEventListener("visibilitychange", hidden);
    window.addEventListener("pagehide", cancel);
    return () => {
      document.removeEventListener("visibilitychange", hidden);
      window.removeEventListener("pagehide", cancel);
      cancel();
    };
  }, [cancel]);

  function renderPngBlob(
    valid: () => boolean,
    onBlob: (blob: Blob) => void,
    onFail: () => void,
    onCancel?: () => void,
  ) {
    const img = image.current;
    if (
      !img ||
      !img.complete ||
      img.naturalWidth < 1 ||
      !isSameOriginUrl(img.currentSrc || img.src, location.href)
    ) {
      onFail();
      return;
    }
    try {
      const target = document.createElement("canvas");
      canvas.current = target;
      const size =
        img.naturalWidth * Math.max(1, Math.ceil(960 / img.naturalWidth));
      target.width = size;
      target.height = size;
      const context = target.getContext("2d");
      if (!context) {
        onFail();
        return;
      }
      context.imageSmoothingEnabled = false;
      context.fillStyle = "#ffffff";
      context.fillRect(0, 0, size, size);
      context.drawImage(img, 0, 0, size, size);
      const logoImg = logoOverlay?.enabled ? logoOverlay.image.current : null;
      if (
        logoImg &&
        logoImg.complete &&
        logoImg.naturalWidth > 0 &&
        isSameOriginUrl(logoImg.currentSrc || logoImg.src, location.href)
      ) {
        const badgeSize = Math.round(size * 0.16);
        const pad = Math.round(badgeSize * 0.14);
        const boxSize = badgeSize + pad * 2;
        const boxX = Math.round((size - boxSize) / 2);
        const radius = Math.round(boxSize * 0.22);
        context.save();
        context.imageSmoothingEnabled = true;
        context.imageSmoothingQuality = "high";
        context.fillStyle = "#ffffff";
        context.beginPath();
        context.roundRect(boxX, boxX, boxSize, boxSize, radius);
        context.fill();
        context.beginPath();
        context.roundRect(boxX + pad, boxX + pad, badgeSize, badgeSize, Math.round(badgeSize * 0.18));
        context.clip();
        context.drawImage(logoImg, boxX + pad, boxX + pad, badgeSize, badgeSize);
        context.restore();
      }
      target.toBlob((blob) => {
        if (!valid()) {
          onCancel?.();
          return;
        }
        if (!blob || blob.type !== "image/png") {
          onFail();
          return;
        }
        target.width = 0;
        target.height = 0;
        canvas.current = null;
        onBlob(blob);
      }, "image/png");
    } catch {
      onFail();
    }
  }

  function save() {
    if (busy || copying || !allowed.current || document.hidden) return;
    resetWork();
    const current = ++generation.current;
    const valid = () =>
      current === generation.current && allowed.current && !document.hidden;
    const failed = () => {
      if (!valid()) return;
      cancel();
      const failureGen = generation.current;
      setMessage(qrMessages.saveFailed);
      messageTimer.current = setTimeout(() => {
        if (generation.current === failureGen) setMessage("");
      }, 3500);
    };
    setBusy(true);
    renderPngBlob(
      valid,
      (blob) => {
        try {
          url.current = URL.createObjectURL(blob);
          const link = document.createElement("a");
          link.href = url.current;
          link.download =
            systemName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_") +
            "-collection-code.png";
          document.body.append(link);
          link.click();
          link.remove();
          setBusy(false);
          setMessage(qrMessages.saveSuccess);
          messageTimer.current = setTimeout(() => {
            if (valid()) setMessage("");
          }, 3000);
          timer.current = setTimeout(() => {
            if (url.current) URL.revokeObjectURL(url.current);
            url.current = null;
          }, 60000);
        } catch {
          failed();
        }
      },
      failed,
    );
  }

  function copy() {
    if (busy || copying || !allowed.current || document.hidden) return;
    resetWork();
    const current = ++generation.current;
    const valid = () =>
      current === generation.current && allowed.current && !document.hidden;
    const failed = (detail?: string) => {
      if (!valid()) return;
      cancel();
      const failureGen = generation.current;
      setMessage(detail ?? qrMessages.copyFailed);
      messageTimer.current = setTimeout(() => {
        if (generation.current === failureGen) setMessage("");
      }, 3500);
    };
    if (
      typeof navigator === "undefined" ||
      typeof navigator.clipboard?.write !== "function" ||
      typeof ClipboardItem === "undefined"
    ) {
      failed(qrMessages.copyUnsupported);
      return;
    }
    setCopying(true);
    // Invoke clipboard.write synchronously with a Promise<Blob> so Safari/WebKit preserves transient user activation.
    const blobPromise = new Promise<Blob>((resolve, reject) => {
      renderPngBlob(
        valid,
        resolve,
        () => reject(new Error("qr_render_failed")),
        () => reject(new Error("qr_render_cancelled")),
      );
    });
    // Prevent unhandled rejection if clipboard.write rejects before toBlob settles.
    void blobPromise.catch(() => undefined);
    try {
      void navigator.clipboard
        .write([new ClipboardItem({ "image/png": blobPromise })])
        .then(
          () => {
            if (!valid()) return;
            setCopying(false);
            setCopied(true);
            setMessage(qrMessages.copySuccess);
            copiedTimer.current = setTimeout(() => {
              if (valid()) setCopied(false);
            }, 2000);
            messageTimer.current = setTimeout(() => {
              if (valid()) setMessage("");
            }, 3000);
          },
          () => failed(),
        );
    } catch {
      void blobPromise.catch(() => undefined);
      failed();
    }
  }

  return { busy, copying, copied, message, save, copy, cancel, clearMessage };
}
