import {
  useCallback,
  useLayoutEffect,
  useMemo,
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
  copying: boolean;
  silent?: boolean;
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
    readonly src?: string | null;
    readonly image: RefObject<HTMLImageElement | null>;
  },
  source?: string,
) {
  const [status, setStatus] = useState<TransferState>("idle");
  type Message = "copySuccess" | "copyFailed" | "copyUnsupported" | "saveSuccess" | "saveFailed";
  const [message, setMessage] = useState<Message | null>(null);
  const logo = logoOverlay?.enabled ? logoOverlay.image : null;
  const logoSource = logoOverlay?.enabled ? logoOverlay.src : null;
  const resource = useMemo(() => ({ image, source, logo, logoSource, systemName }),
    [image, source, logo, logoSource, systemName]);
  const session = useRef<{ active: Transfer | null; resource: typeof resource } | null>(null);

  const cancel = useCallback(() => {
    if (!session.current) return;
    dispose(session.current.active);
    session.current.active = null;
    setStatus("idle");
    setMessage(null);
  }, []);
  const clearMessage = useCallback(() => {
    clearTimeout(session.current?.active?.messageTimer);
    setMessage(null);
  }, []);
  // Text and PNG copies compete for the same clipboard. A requested file
  // download can still finish, but must not replace newer text feedback.
  function beforeTextCopy() {
    const work = session.current?.active;
    if (work?.pending && work.copying) return cancel();
    if (work?.pending) work.silent = true;
    clearMessage();
  }
  useLayoutEffect(() => {
    if (!available) return;
    const events = new AbortController();
    session.current = { active: null, resource };
    document.addEventListener("visibilitychange", () => {
      if (document.hidden) cancel();
    }, events);
    window.addEventListener("pagehide", cancel, events);
    return () => {
      events.abort();
      cancel();
      session.current = null;
    };
  }, [available, cancel, resource]);

  function transfer(mode: "copying" | "saving") {
    const owner = session.current;
    if (owner?.resource !== resource || owner.active?.pending || document.hidden) return;
    dispose(owner.active);
    const copying = mode === "copying";
    const work: Transfer = { pending: true, copying };
    owner.active = work;
    setMessage(null);
    setStatus(mode);
    const valid = () => owner.active === work && work.pending && !document.hidden;

    function finish(success: boolean, text: Message) {
      if (!valid()) return;
      work.pending = false;
      if (!success) dispose(work);
      setStatus(success && copying ? "copied" : "idle");
      if (!work.silent) {
        setMessage(text);
        work.messageTimer = window.setTimeout(() => setMessage(null), success ? 3000 : 3500);
      }
      if (success && copying) work.copiedTimer = window.setTimeout(() => setStatus("idle"), 2000);
      if (work.url) work.revokeTimer = window.setTimeout(() => revoke(work), 60000);
    }
    const failed = () => finish(false, copying ? "copyFailed" : "saveFailed");

    try {
      if (copying && (typeof navigator === "undefined" ||
          typeof navigator.clipboard?.write !== "function" || typeof ClipboardItem === "undefined")) {
        return finish(false, "copyUnsupported");
      }
      const img = image.current;
      if (!readyImage(img)) return failed();
      const target = document.createElement("canvas");
      work.canvas = target;
      drawQr(target, img, logo?.current ?? null);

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
        void Promise.all([png, write]).then(() => finish(true, "copySuccess"), failed);
      } else {
        encode((blob) => {
          try {
            downloadPng(work, blob, systemName);
            finish(true, "saveSuccess");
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
    message: message ? qrMessages[message] : "",
    save: () => transfer("saving"),
    copy: () => transfer("copying"),
    cancel,
    beforeTextCopy,
    clearMessage,
  };
}
