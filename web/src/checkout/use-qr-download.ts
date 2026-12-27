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

type TransferState = "idle" | "saving" | "copying" | "copied";

interface Transfer {
  pending: boolean;
  canvas?: HTMLCanvasElement;
  url?: string;
  revokeTimer?: number;
  copiedTimer?: number;
  messageTimer?: number;
}

function readyImage(image: HTMLImageElement | null): image is HTMLImageElement {
  return Boolean(image?.complete && image.naturalWidth > 0 &&
    isSameOriginUrl(image.currentSrc || image.src, location.href));
}

function releaseCanvas(work: Transfer) {
  if (!work.canvas) return;
  work.canvas.width = 0;
  work.canvas.height = 0;
  work.canvas = undefined;
}

function revoke(work: Transfer) {
  if (work.url) URL.revokeObjectURL(work.url);
  work.url = undefined;
}

function dispose(work: Transfer | null) {
  if (!work) return;
  releaseCanvas(work);
  revoke(work);
  clearTimeout(work.revokeTimer);
  clearTimeout(work.copiedTimer);
  clearTimeout(work.messageTimer);
}

function drawQr(target: HTMLCanvasElement, img: HTMLImageElement, logoImg: HTMLImageElement | null) {
  const size =
    img.naturalWidth * Math.max(1, Math.ceil(960 / img.naturalWidth));
  target.width = size;
  target.height = size;
  const context = target.getContext("2d");
  if (!context) throw new Error("qr_render_failed");
  context.imageSmoothingEnabled = false;
  context.fillStyle = "#ffffff";
  context.fillRect(0, 0, size, size);
  context.drawImage(img, 0, 0, size, size);
  if (readyImage(logoImg)) {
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
}

function downloadPng(work: Transfer, blob: Blob, systemName: string) {
  const link = document.createElement("a");
  work.url = URL.createObjectURL(blob);
  link.href = work.url;
  link.download =
    systemName.replace(/[<>:"/\\|?*\u0000-\u001f]/g, "_") +
    "-collection-code.png";
  try {
    document.body.append(link);
    link.click();
  } finally {
    link.remove();
  }
}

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
  const [status, setStatus] = useState<TransferState>("idle");
  const [message, setMessage] = useState("");
  const active = useRef<Transfer | null>(null);
  const allowed = useRef(available);
  allowed.current = available;

  const cancel = useCallback(() => {
    dispose(active.current);
    active.current = null;
    setStatus("idle");
    setMessage("");
  }, []);
  const clearMessage = useCallback(() => {
    clearTimeout(active.current?.messageTimer);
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

  function transfer(mode: "copying" | "saving") {
    if (active.current?.pending || !allowed.current || document.hidden) return;
    dispose(active.current);
    const work: Transfer = { pending: true };
    active.current = work;
    setStatus(mode);
    const copying = mode === "copying";
    const valid = () => active.current === work && work.pending && allowed.current && !document.hidden;

    function finish(success: boolean, text: string) {
      if (!valid()) return;
      work.pending = false;
      if (!success) dispose(work);
      setStatus(success && copying ? "copied" : "idle");
      setMessage(text);
      work.messageTimer = window.setTimeout(() => setMessage(""), success ? 3000 : 3500);
      if (success && copying) work.copiedTimer = window.setTimeout(() => setStatus("idle"), 2000);
      if (work.url) work.revokeTimer = window.setTimeout(() => revoke(work), 60000);
    }
    const failed = () => finish(false, copying ? qrMessages.copyFailed : qrMessages.saveFailed);

    try {
      if (copying && (typeof navigator === "undefined" ||
          typeof navigator.clipboard?.write !== "function" || typeof ClipboardItem === "undefined")) {
        return finish(false, qrMessages.copyUnsupported);
      }
      const img = image.current;
      if (!readyImage(img)) return failed();
      const target = document.createElement("canvas");
      work.canvas = target;
      drawQr(target, img, logoOverlay?.enabled ? logoOverlay.image.current : null);

      const encode = (resolve: (blob: Blob) => void, reject: (error: Error) => void) => {
        target.toBlob((blob) => {
          releaseCanvas(work);
          if (!valid()) return reject(new Error("qr_render_cancelled"));
          if (blob?.type !== "image/png") return reject(new Error("qr_render_failed"));
          resolve(blob);
        }, "image/png");
      };
      if (copying) {
        // Call write during the user gesture. A denied write can leave the PNG promise unobserved.
        const png = new Promise<Blob>(encode);
        void png.catch(() => undefined);
        const write = navigator.clipboard.write([new ClipboardItem({ "image/png": png })]);
        void Promise.all([png, write]).then(() => finish(true, qrMessages.copySuccess), failed);
      } else {
        encode((blob) => {
          try {
            downloadPng(work, blob, systemName);
            finish(true, qrMessages.saveSuccess);
          } catch {
            failed();
          }
        }, failed);
      }
    } catch {
      failed();
    }
  }

  return {
    busy: status === "saving",
    copying: status === "copying",
    copied: status === "copied",
    message,
    save: () => transfer("saving"),
    copy: () => transfer("copying"),
    cancel,
    clearMessage,
  };
}
