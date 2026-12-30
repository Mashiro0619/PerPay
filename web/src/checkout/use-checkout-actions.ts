import { useEffect, useState, type MouseEvent } from "react";
import { checkoutMoney } from "../../../src/shared/checkout-view";
import { alipayQrLaunchUrl } from "../../../src/shared/collection-code";
import { copyCheckoutAmount, isAlipaySchemeBlockedBrowser, navigateToAlipayScheme } from "./alipay-launch";
import type { useCheckoutSession } from "./use-checkout-session";
import type { useQrDownload } from "./use-qr-download";

type CopyResult = { field: "amount" | "orderNo"; copied: boolean; value: string };
type LaunchHint =
  | { status: "wechatBlocked" | "unsupported" | "unavailable" }
  | { status: "launching" | "launchingCopied"; cents: number; payload: string };
type Launch = { phase: "idle" | "checking"; hint?: never } | { phase: "attempted"; hint?: LaunchHint };

const idle: Launch = { phase: "idle" };
const attempted: Launch = { phase: "attempted" };

export function useCheckoutActions(
  session: ReturnType<typeof useCheckoutSession>,
  download: ReturnType<typeof useQrDownload>,
  cents: number,
  launchAvailable: boolean,
) {
  const { controller, gestures, isPreview, state, display, status, messages } = session;
  const canPay = status.phase === "pay";
  const order = state.order;
  const payload = order?.payment_instructions?.collection_code_payload;
  const directLaunchUrl = payload ? alipayQrLaunchUrl(payload) : null;
  const [blockedBrowser] = useState(() =>
    !isPreview && typeof navigator !== "undefined" && isAlipaySchemeBlockedBrowser(navigator.userAgent),
  );
  const canLaunchAlipay = display.show_alipay_launch && !blockedBrowser && canPay &&
    (directLaunchUrl !== null || launchAvailable);
  const [launch, setLaunch] = useState<Launch>(idle);
  const [copyResult, setCopyResult] = useState<CopyResult | null>(null);
  const hint = launch.hint;
  const currentHint = hint && canPay &&
    (!("cents" in hint) || (hint.cents === cents && hint.payload === payload)) ? hint : null;

  const copyValue = copyResult?.field === "orderNo"
    ? order?.merchant_order_no
    : canPay ? (cents / 100).toFixed(2) : null;
  const displayedCopy = copyResult?.value === copyValue ? copyResult : null;
  const copiedField = displayedCopy?.copied ? displayedCopy.field : null;
  const copyMessage = !displayedCopy
    ? download.message
    : !displayedCopy.copied ? messages.copyUnsupported
    : copiedField === "amount" ? messages.copyAmountSuccess(checkoutMoney(cents)) : messages.copyOrderNoSuccess;
  const actionFeedback = !currentHint ? status.feedback
    : "cents" in currentHint ? messages.alipayLaunch[currentHint.status](checkoutMoney(currentHint.cents))
    : messages.alipayLaunch[currentHint.status];

  function retireLaunch() {
    gestures.launch.cancel();
    setLaunch(current => current.phase === "idle" ? current : attempted);
  }

  function showHint(value: LaunchHint) {
    if (!("cents" in value)) gestures.launch.cancel();
    setLaunch({ phase: "attempted", hint: value });
    setCopyResult(null);
    download.clearMessage();
  }

  async function copyField(field: CopyResult["field"] | "launch", amount = cents, launching?: () => boolean) {
    if (isPreview) return false;
    if (field !== "launch" && launch.phase === "checking") retireLaunch();
    const own = gestures.clipboard.begin();
    const value = field === "orderNo" ? order?.merchant_order_no : (amount / 100).toFixed(2);
    const current = () => {
      if (!own() || document.hidden || (launching && !launching())) return false;
      if (field === "orderNo") return controller.getSnapshot().order?.merchant_order_no === value;
      return controller.currentPayment()?.payable_amount_cents === amount;
    };
    if (!value || !current()) return false;
    download.beforeTextCopy();
    const copied = await copyCheckoutAmount(value, current);
    if (!current()) return false;
    if (field !== "launch") {
      download.clearMessage();
      setCopyResult({ field, copied, value });
    }
    return copied;
  }

  async function launchAlipay(event?: MouseEvent<HTMLAnchorElement>) {
    const payment = !isPreview && canLaunchAlipay && controller.currentPayment();
    if (!payment || payment.payable_amount_cents !== cents || payment.collection_code_payload !== payload) {
      event?.preventDefault();
      return;
    }
    if (!event && launch.phase === "checking") return;
    const active = gestures.launch.begin();
    const own = () => active() && controller.getSnapshot().order?.display?.show_alipay_launch !== false;
    // Clipboard permission and the direct link both require the original click.
    const copying = copyField("launch", cents, own);
    if (isAlipaySchemeBlockedBrowser(navigator.userAgent)) {
      event?.preventDefault();
      showHint({ status: "wechatBlocked" });
      return;
    }
    if (event && payload) {
      showHint({ status: "launching", cents, payload });
      const copied = await copying;
      const current = controller.currentPayment();
      if (copied && own() && current?.payable_amount_cents === cents && current.collection_code_payload === payload) {
        showHint({ status: "launchingCopied", cents, payload });
      }
      return;
    }

    setLaunch({ phase: "checking" });
    try {
      await controller.ensureLatest();
      if (!own()) return;
      const latest = controller.currentPayment();
      if (!latest) return;
      const code = latest.collection_code_payload;
      const url = code && alipayQrLaunchUrl(code);
      if (!url || !code) return showHint({ status: "unsupported" });
      const amount = latest.payable_amount_cents;
      const copied = await (amount === cents ? copying : copyField("launch", amount, own));
      // Polls can change either payment fact while the clipboard is pending.
      const current = controller.currentPayment();
      if (!own() || current?.payable_amount_cents !== amount || current.collection_code_payload !== code) return;
      showHint({ status: copied ? "launchingCopied" : "launching", cents: amount, payload: code });
      navigateToAlipayScheme(url);
    } catch {
      if (own() && controller.currentPayment()) showHint({ status: "unavailable" });
    } finally {
      if (own()) setLaunch(current => current.phase === "checking" ? attempted : current);
    }
  }

  function checkPayment() {
    if (isPreview) return;
    retireLaunch();
    gestures.clipboard.cancel();
    void controller.refresh(true);
  }

  function prepareQrDialog() {
    if (launch.phase === "checking") retireLaunch();
    gestures.clipboard.cancel();
  }

  function transferQr(mode: "copy" | "save") {
    retireLaunch();
    gestures.clipboard.cancel();
    download[mode]();
  }

  useEffect(() => {
    if (!canPay || !display.show_alipay_launch) {
      gestures.launch.cancel();
      setLaunch(idle);
    }
  }, [canPay, display.show_alipay_launch, gestures]);
  useEffect(() => {
    if (!state.feedback) return;
    gestures.clipboard.cancel();
    setCopyResult(null);
    download.clearMessage();
  }, [state.feedback, gestures, download.clearMessage]);
  useEffect(() => {
    if (!hint || !canPay) return;
    if (!currentHint) {
      gestures.launch.cancel();
      setLaunch(attempted);
      return;
    }
    const timer = window.setTimeout(() => {
      gestures.launch.cancel();
      setLaunch(attempted);
    }, 5000);
    return () => window.clearTimeout(timer);
  }, [canPay, hint, currentHint, gestures]);
  useEffect(() => {
    if (download.message) {
      gestures.clipboard.cancel();
      setCopyResult(null);
    }
  }, [download.message, gestures]);
  useEffect(() => {
    if (!copyResult) return;
    if (!displayedCopy) {
      setCopyResult(null);
      return;
    }
    const timer = window.setTimeout(() => setCopyResult(null), 2400);
    return () => window.clearTimeout(timer);
  }, [copyResult, displayedCopy]);

  return {
    canLaunchAlipay, directLaunchUrl, launchingAlipay: launch.phase === "checking",
    offerSave: !canLaunchAlipay || launch.phase !== "idle",
    copiedField, copyMessage, actionFeedback, copyField, launchAlipay, checkPayment, prepareQrDialog, transferQr,
  };
}
