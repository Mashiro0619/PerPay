import type { RefObject } from "react";
import { Check, Copy, Download, X } from "lucide-react";
import { Button } from "../components/ui/button";
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from "../components/ui/dialog";
import { Spinner } from "../components/ui/spinner";
import {
  getCheckoutMessages,
  type CheckoutMessages,
} from "../../../src/shared/checkout-i18n";
import type { CheckoutBrandAccent } from "../../../src/shared/checkout-display";

const DEFAULT_QR_MESSAGES = getCheckoutMessages("zh-CN").qr;

export default function CheckoutQrDialog({
  open,
  onOpenChange,
  qrSource,
  formattedAmount,
  amountIntegerDigits,
  onImageError,
  finalFocus,
  onCopy,
  onSave,
  copying = false,
  copied = false,
  saving = false,
  actionsDisabled = false,
  actionMessage = "",
  qrMessages = DEFAULT_QR_MESSAGES,
  brandAccent = "default",
  customBrandColor = false,
  logoCenterUrl = null,
  onLogoError,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  qrSource: string;
  formattedAmount: string;
  amountIntegerDigits: number;
  onImageError: () => void;
  finalFocus?: RefObject<HTMLButtonElement | null>;
  onCopy?: () => void;
  onSave?: () => void;
  copying?: boolean;
  copied?: boolean;
  saving?: boolean;
  actionsDisabled?: boolean;
  actionMessage?: string;
  qrMessages?: CheckoutMessages["qr"];
  brandAccent?: CheckoutBrandAccent;
  customBrandColor?: boolean;
  logoCenterUrl?: string | null;
  onLogoError?: () => void;
}) {
  const showActions = Boolean(onCopy || onSave);
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        className="checkout-qr-dialog"
        data-checkout-accent={
          customBrandColor ? "custom" : brandAccent !== "default" ? brandAccent : undefined
        }
        showCloseButton={false}
        finalFocus={finalFocus}
      >
        <DialogHeader className="checkout-qr-header">
          <DialogTitle>{qrMessages.dialogTitle}</DialogTitle>
          <DialogClose
            render={<Button variant="ghost" size="icon-sm" aria-label={qrMessages.dialogCloseAria} />}
          >
            <X aria-hidden="true" />
          </DialogClose>
        </DialogHeader>
        <div className="checkout-qr-body">
          <div className="checkout-qr-stage" data-qr-dialog-body>
            {logoCenterUrl ? (
              <div className="checkout-qr-stage-box">
                <img
                  src={qrSource}
                  width={640}
                  height={640}
                  fetchPriority="low"
                  className="rounded-lg bg-white"
                  alt={qrMessages.dialogAlt}
                  data-qr-dialog-image
                  onError={onImageError}
                />
                <span className="checkout-qr-logo-badge checkout-qr-logo-badge-lg" aria-hidden="true">
                  <img src={logoCenterUrl} alt="" onError={onLogoError} />
                </span>
              </div>
            ) : (
              <img
                src={qrSource}
                width={640}
                height={640}
                fetchPriority="low"
                className="rounded-lg bg-white"
                alt={qrMessages.dialogAlt}
                data-qr-dialog-image
                onError={onImageError}
              />
            )}
          </div>
          <div className="checkout-qr-information">
            <p
              className="checkout-qr-amount text-center text-2xl font-semibold tracking-tight whitespace-nowrap tabular-nums"
              data-checkout-money-digits={amountIntegerDigits}
            >
              {formattedAmount}
            </p>
            <DialogDescription>
              {qrMessages.dialogDescription}
            </DialogDescription>
            {showActions && (
              <div
                className="flex flex-wrap items-center justify-center gap-2 pt-0.5"
                data-qr-dialog-actions
              >
                {onCopy && (
                  <Button
                    type="button"
                    variant="outline"
                    size="sm"
                    className="min-w-[7.5rem]"
                    disabled={actionsDisabled || copying || saving}
                    aria-busy={copying || undefined}
                    onClick={onCopy}
                  >
                    {copying ? (
                      <Spinner aria-hidden="true" data-icon="inline-start" />
                    ) : copied ? (
                      <Check aria-hidden="true" data-icon="inline-start" />
                    ) : (
                      <Copy aria-hidden="true" data-icon="inline-start" />
                    )}
                    {copied ? qrMessages.copied : qrMessages.copy}
                  </Button>
                )}
                {onSave && (
                  <Button
                    type="button"
                    variant="default"
                    size="sm"
                    className="min-w-[7.5rem]"
                    disabled={actionsDisabled || saving || copying}
                    aria-busy={saving || undefined}
                    onClick={onSave}
                  >
                    {saving ? (
                      <Spinner aria-hidden="true" data-icon="inline-start" />
                    ) : (
                      <Download aria-hidden="true" data-icon="inline-start" />
                    )}
                    {qrMessages.save}
                  </Button>
                )}
              </div>
            )}
            {showActions && (
              <p
                className="checkout-qr-dialog-status text-center text-xs leading-5 text-muted-foreground"
                role="status"
                data-qr-dialog-status
              >
                {actionMessage || "\u00A0"}
              </p>
            )}
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
