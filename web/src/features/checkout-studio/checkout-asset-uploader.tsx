import { useEffect, useId, useRef, useState } from "react";
import { ImageIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import { Field, FieldDescription, FieldLabel } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { toast } from "@/components/ui/toast";
import {
  deleteCheckoutAsset,
  processCheckoutAssetFile,
  type ProcessedCheckoutAsset,
  uploadCheckoutAsset,
} from "@/lib/checkout-asset-upload";
import {
  CHECKOUT_ASSET_RULES,
  type CheckoutAssetKind,
  type CheckoutAssetOwnerType,
} from "../../../../src/shared/checkout-asset";
import {
  CHECKOUT_BANNER_HEIGHT_LABELS,
  CHECKOUT_BANNER_HEIGHTS,
  CHECKOUT_BG_BLUR_MAX,
  CHECKOUT_BG_BLUR_MIN,
  CHECKOUT_BG_OVERLAY_MAX,
  CHECKOUT_BG_OVERLAY_MIN,
  CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH,
  type CheckoutBannerHeight,
} from "../../../../src/shared/checkout-display";
import { cn } from "cn";

export function CheckoutAssetUploader({
  ownerType,
  ownerId,
  kind,
  ownVersion,
  effectiveVersion,
  previewUrl,
  disabled = false,
  onRefresh,
  bannerHeight,
  onBannerHeightChange,
  bgBlur,
  onBgBlurChange,
  bgOverlay,
  onBgOverlayChange,
  supportQrLabel,
  onSupportQrLabelChange,
}: {
  ownerType: CheckoutAssetOwnerType;
  ownerId: string;
  kind: CheckoutAssetKind;
  ownVersion: string | null;
  effectiveVersion: string | null;
  previewUrl: string | null;
  disabled?: boolean;
  onRefresh: () => void;
  bannerHeight?: CheckoutBannerHeight;
  onBannerHeightChange?: (height: CheckoutBannerHeight) => void;
  bgBlur?: number;
  onBgBlurChange?: (blur: number) => void;
  bgOverlay?: number;
  onBgOverlayChange?: (overlay: number) => void;
  supportQrLabel?: string | null;
  onSupportQrLabelChange?: (label: string | null) => void;
}) {
  const idPrefix = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  // Freeze the version at selection time. A background refetch must not authorize a stale edit.
  const [change, setChange] = useState<
    | { asset: ProcessedCheckoutAsset; version: string | null }
    | { asset: null; version: string }
    | null
  >(null);
  const [localUrl, setLocalUrl] = useState<string | null>(null);
  useEffect(() => {
    if (!change?.asset) {
      setLocalUrl(null);
      return;
    }
    const { bytes, mimeType } = change.asset;
    const url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }));
    setLocalUrl(url);
    return () => URL.revokeObjectURL(url);
  }, [change]);
  const rule = CHECKOUT_ASSET_RULES[kind];
  const isInherited = !ownVersion && Boolean(effectiveVersion);
  const maxKb = Math.round(rule.maxBytes / 1024);

  const handleFile = async (file: File | undefined) => {
    if (!file) return;
    setBusy(true);
    try {
      const processed = await processCheckoutAssetFile(file, kind);
      setChange({ asset: processed, version: ownVersion });
    } catch (err) {
      toast.add({
        title: `处理${rule.label}失败`,
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusy(false);
      if (inputRef.current) inputRef.current.value = "";
    }
  };

  const removing = change?.asset === null;
  const action = removing ? "移除" : "发布";
  const handlePublish = async () => {
    if (!change || busy || disabled) return;
    setBusy(true);
    try {
      if (change.asset) {
        await uploadCheckoutAsset(ownerType, ownerId, kind, change.asset, change.version);
      } else {
        await deleteCheckoutAsset(ownerType, ownerId, kind, change.version);
      }
      onRefresh();
      setChange(null);
      toast.add({ title: `已${action}${rule.label}`, type: "success" });
    } catch (err) {
      if (err instanceof ApiError && err.code === "checkout_asset_version_conflict") {
        setChange(null);
        onRefresh();
      }
      toast.add({
        title: `${action}${rule.label}失败`,
        description: err instanceof Error ? err.message : undefined,
        type: "error",
      });
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-card/60 p-3">
      <div className="flex items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div
            className={cn(
              "flex shrink-0 items-center justify-center overflow-hidden rounded-md border border-border bg-muted/40",
              kind === "support_qr" ? "size-10" : "h-10 w-14",
            )}
          >
            {previewUrl ? (
              <img
                src={previewUrl}
                alt={rule.label}
                className="block size-full object-cover"
              />
            ) : (
              <ImageIcon className="size-4 text-muted-foreground" aria-hidden="true" />
            )}
          </div>
          <div className="min-w-0">
            <div className="flex flex-wrap items-center gap-1.5">
              <span className="text-[13px] font-medium text-foreground">{rule.label}</span>
              {isInherited && (
                <Badge variant="secondary" className="h-4 px-1.5 text-[10px]">
                  沿用主题素材
                </Badge>
              )}
              {ownVersion && (
                <Badge variant="outline" className="h-4 px-1.5 text-[10px]">
                  已上传
                </Badge>
              )}
            </div>
          </div>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          <Input
            ref={inputRef}
            id={`${idPrefix}-file`}
            type="file"
            tabIndex={-1}
            aria-label={`上传${rule.label}`}
            accept="image/png,image/jpeg,image/webp"
            className="sr-only"
            disabled={disabled || busy}
            onChange={(e) => void handleFile(e.target.files?.[0])}
          />
          <Button
            type="button"
            variant="outline"
            size="xs"
            aria-label={`${ownVersion ? "更换" : "选择"}${rule.label}`}
            disabled={disabled || busy}
            onClick={() => inputRef.current?.click()}
          >
            <UploadIcon data-icon="inline-start" aria-hidden="true" />
            <ButtonBusyContent pending={busy}>
              {ownVersion ? "换图" : "选图"}
            </ButtonBusyContent>
          </Button>
          {ownVersion && (
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label={`删除${rule.label}`}
              disabled={disabled || busy}
              onClick={() => setChange({ asset: null, version: ownVersion })}
            >
              <Trash2Icon className="size-3.5 text-muted-foreground" aria-hidden="true" />
            </Button>
          )}
        </div>
      </div>

      <p className="text-[11px] leading-snug text-muted-foreground">
        建议 {rule.recommendedWidth}×{rule.recommendedHeight}px · PNG/WebP ≤ {maxKb} KB
      </p>
      <ConfirmDialog
        open={change !== null}
        onOpenChange={(open) => { if (!open) setChange(null); }}
        title={`立即${action}${rule.label}？`}
        description={
          (ownerType === "site" ? "本站买家刷新付款页后即可看到变化。" :
            ownerType === "defaults" ? "将更新默认工坊的素材，新建网站不会自动复制图片。" : "变更会影响使用该素材的所有网站。") +
          (removing && ownerType === "site" && kind !== "support_qr"
            ? "若已绑定的主题有同类图片，将重新显示主题图片。"
            : "") +
          "放弃外观草稿不会撤销这次操作。"
        }
        confirmLabel={`立即${action}`}
        destructive={removing}
        pending={busy}
        confirmDisabled={disabled || (!removing && !localUrl)}
        onConfirm={handlePublish}
      >
        {(removing ? previewUrl : localUrl) && (
          <img
            alt={`即将${action}的${rule.label}`}
            src={(removing ? previewUrl : localUrl) ?? undefined}
            className="mx-auto max-h-[32dvh] max-w-full rounded-md object-contain"
          />
        )}
      </ConfirmDialog>

      {kind === "banner" && bannerHeight && onBannerHeightChange && (
        <div className="flex items-center justify-between gap-2 border-t border-border/60 pt-2">
          <span className="text-xs text-muted-foreground">横幅高度</span>
          <div className="inline-flex rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_BANNER_HEIGHTS.map((h) => (
              <Button
                key={h}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={bannerHeight === h}
                onClick={() => onBannerHeightChange(h)}
                className={cn(
                  "h-auto rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                  bannerHeight === h
                    ? "bg-background text-foreground shadow-xs hover:bg-background"
                    : "text-muted-foreground hover:bg-transparent hover:text-foreground",
                )}
              >
                {CHECKOUT_BANNER_HEIGHT_LABELS[h].split(" ")[0]}
              </Button>
            ))}
          </div>
        </div>
      )}

      {kind === "background" &&
        effectiveVersion &&
        bgBlur !== undefined &&
        onBgBlurChange &&
        bgOverlay !== undefined &&
        onBgOverlayChange && (
          <div className="grid grid-cols-2 gap-3 border-t border-border/60 pt-2">
            <Field className="gap-1">
              <FieldLabel
                htmlFor={`${idPrefix}-blur`}
                className="flex items-center justify-between text-[11px] font-normal text-muted-foreground"
              >
                <span>毛玻璃模糊</span>
                <span className="font-mono text-foreground tabular-nums">{bgBlur}px</span>
              </FieldLabel>
              <Input
                id={`${idPrefix}-blur`}
                type="range"
                min={CHECKOUT_BG_BLUR_MIN}
                max={CHECKOUT_BG_BLUR_MAX}
                value={bgBlur}
                disabled={disabled}
                onChange={(e) => onBgBlurChange(Number(e.target.value))}
                className="h-5 border-0 bg-transparent px-0 py-0 accent-foreground shadow-none focus-visible:ring-0"
              />
            </Field>
            <Field className="gap-1">
              <FieldLabel
                htmlFor={`${idPrefix}-overlay`}
                className="flex items-center justify-between text-[11px] font-normal text-muted-foreground"
              >
                <span>遮罩浓度</span>
                <span className="font-mono text-foreground tabular-nums">{bgOverlay}%</span>
              </FieldLabel>
              <Input
                id={`${idPrefix}-overlay`}
                type="range"
                min={CHECKOUT_BG_OVERLAY_MIN}
                max={CHECKOUT_BG_OVERLAY_MAX}
                value={bgOverlay}
                disabled={disabled}
                onChange={(e) => onBgOverlayChange(Number(e.target.value))}
                className="h-5 border-0 bg-transparent px-0 py-0 accent-foreground shadow-none focus-visible:ring-0"
              />
            </Field>
          </div>
        )}

      {kind === "support_qr" && onSupportQrLabelChange && (
        <Field className="border-t border-border/60 pt-2">
          <FieldLabel htmlFor={`${idPrefix}-qr-label`} className="text-xs">
            按钮文案
          </FieldLabel>
          <Input
            id={`${idPrefix}-qr-label`}
            value={supportQrLabel ?? ""}
            disabled={disabled}
            maxLength={CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH}
            placeholder="扫码联系客服"
            className="h-8 text-xs"
            onChange={(e) => onSupportQrLabelChange(e.target.value || null)}
          />
          <FieldDescription className="text-[11px]">
            买家付款遇阻时，可点击页脚按钮弹出客服二维码。
          </FieldDescription>
        </Field>
      )}
    </div>
  );
}
