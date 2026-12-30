import { useEffect, useRef, useState } from "react";
import type { CheckoutMessages } from "../../../src/shared/checkout-i18n";
import { useQrDownload } from "./use-qr-download";

type ImageState = { url: string; failed: boolean; retry: number };

function imageSource({ url, retry }: ImageState) {
  if (!retry || url.startsWith("blob:") || url.startsWith("data:")) return url;
  return url + (url.includes("?") ? "&" : "?") + "retry=" + retry;
}

// A pause leaves a dialog open with its explanatory message. A terminal
// result dismisses it and returns focus to the updated status heading.
export function usePaymentQr({
  url, logoUrl, overlayLogo, canPay, paymentPaused, systemName, messages,
}: {
  url: string;
  logoUrl: string | null;
  overlayLogo: boolean;
  canPay: boolean;
  paymentPaused: boolean;
  systemName: string;
  messages: CheckoutMessages["qr"];
}) {
  const [image, setImage] = useState<ImageState>({ url, failed: false, retry: 0 });
  const [expanded, setExpanded] = useState(false);
  const [failedLogo, setFailedLogo] = useState<string | null>(null);
  const qrImage = useRef<HTMLImageElement>(null);
  const brandLogoImage = useRef<HTMLImageElement>(null);
  const lastZoomTrigger = useRef<HTMLButtonElement>(null);
  const qrRetryButton = useRef<HTMLButtonElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const wasExpanded = useRef(false);

  if (image.url !== url) setImage({ url, failed: false, retry: 0 });
  const qrSource = imageSource(image);
  const qrFailed = image.failed;
  const canSaveQr = canPay && Boolean(url) && !qrFailed;
  const logoFailed = Boolean(logoUrl && logoUrl === failedLogo);
  const qrLogoOverlayUrl = overlayLogo && !logoFailed ? logoUrl : null;
  const showQrBlock = canPay || (paymentPaused && expanded);
  const download = useQrDownload(qrImage, canSaveQr, systemName, messages, {
    enabled: Boolean(qrLogoOverlayUrl), image: brandLogoImage, src: qrLogoOverlayUrl,
  }, qrSource);

  useEffect(() => {
    const img = brandLogoImage.current;
    setFailedLogo(img?.complete && img.naturalWidth === 0 ? logoUrl : null);
  }, [logoUrl]);
  useEffect(() => {
    if (!canPay) {
      if (!paymentPaused) setExpanded(false);
      if (qrFailed) setImage(current => ({ ...current, failed: false }));
      if (wasExpanded.current && !paymentPaused) heading.current?.focus();
    } else if (qrFailed && wasExpanded.current) {
      qrRetryButton.current?.focus();
    }
    wasExpanded.current = showQrBlock && expanded;
  }, [canPay, expanded, paymentPaused, qrFailed, showQrBlock]);

  function failQr() {
    setImage(current => current === image ? { ...current, failed: true } : current);
    setExpanded(false);
  }

  function retryQr() {
    setImage(current => ({ ...current, failed: false, retry: current.retry + 1 }));
  }

  return {
    heading, qrImage, brandLogoImage, lastZoomTrigger, qrRetryButton, qrSource, qrFailed,
    expanded, setExpanded, download, canSaveQr, showQrBlock, qrLogoOverlayUrl, logoFailed,
    failLogo: () => setFailedLogo(logoUrl), failQr, retryQr,
  };
}
