import { useId, useLayoutEffect, useRef, useState } from "react";
import { ImageIcon, Trash2Icon, UploadIcon } from "lucide-react";
import { ApiError } from "@/api/client";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { Badge } from "@/components/ui/badge";
import { Button, ButtonBusyContent } from "@/components/ui/button";
import { Field, FieldLabel } from "@/components/ui/field";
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
  type SiteCheckoutDisplay,
} from "../../../../src/shared/checkout-display";
import { cn } from "cn";

type StagedAsset =
  | { asset: ProcessedCheckoutAsset; version: string | null; url: string }
  | { asset: null; version: string };

interface UploadState {
  busy: boolean;
  change: StagedAsset | null;
}

export function CheckoutAssetUploader({
  ownerType,
  ownerId,
  kind,
  ownVersion,
  previewUrl,
  disabled,
  display,
  onChange,
  onRefresh,
}: {
  ownerType: CheckoutAssetOwnerType;
  ownerId: string;
  kind: CheckoutAssetKind;
  ownVersion: string | null;
  previewUrl: string | null;
  disabled: boolean;
  display: SiteCheckoutDisplay;
  onChange: (changes: Partial<SiteCheckoutDisplay>) => void;
  onRefresh: () => void;
}) {
  const idPrefix = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const [state, render] = useState<UploadState>({ busy: false, change: null });
  // A second file or confirmation can arrive before React commits the first event.
  const active = useRef(state);
  const conversion = useRef<AbortController | null>(null);
  const { change, busy } = state;
  const rule = CHECKOUT_ASSET_RULES[kind];
  const isInherited = !ownVersion && Boolean(previewUrl);
  const maxKb = Math.round(rule.maxBytes / 1024);
  const removing = change?.asset === null;
  const action = removing ? "移除" : "发布";
  const preview = removing ? previewUrl : change?.url;

  function releasePreview() {
    const staged = active.current.change;
    if (staged?.asset && staged.url) URL.revokeObjectURL(staged.url);
  }
  useLayoutEffect(() => () => {
    conversion.current?.abort();
    releasePreview();
  }, []);

  function update(patch: Partial<UploadState>) {
    if (!inputRef.current) return;
    const next = { ...active.current, ...patch };
    if (next.change !== active.current.change) releasePreview();
    active.current = next;
    render(next);
  }

  async function run(verb: string, task: () => Promise<void>) {
    if (disabled || active.current.busy || !inputRef.current) return;
    update({ busy: true });
    try {
      await task();
    } catch (error) {
      if (error instanceof ApiError && error.code === "checkout_asset_version_conflict") {
        update({ change: null });
        onRefresh();
      }
      if (inputRef.current) toast.add({
        title: `${verb}${rule.label}失败`,
        description: error instanceof Error ? error.message : undefined,
        type: "error",
      });
    } finally {
      update({ busy: false });
    }
  }

  function handleFile(file?: File) {
    if (!file) return;
    return run("处理", async () => {
      const controller = new AbortController();
      conversion.current = controller;
      const asset = await processCheckoutAssetFile(file, kind, controller.signal);
      if (controller.signal.aborted || !inputRef.current) return;
      update({ change: null });
      if (!URL.createObjectURL) throw new Error("当前浏览器不支持图片预览。");
      const url = URL.createObjectURL(new Blob([asset.bytes], { type: asset.mimeType }));
      // A later refresh must not authorize replacing a newer version.
      update({ change: { asset, version: ownVersion, url } });
    });
  }

  function handlePublish() {
    if (!change || change !== active.current.change || (change.asset && !change.url)) return;
    return run(action, async () => {
      if (change.asset) {
        await uploadCheckoutAsset(ownerType, ownerId, kind, change.asset, change.version);
      } else {
        await deleteCheckoutAsset(ownerType, ownerId, kind, change.version);
      }
      // A committed write still invalidates the catalog after leaving this panel.
      onRefresh();
      update({ change: null });
      if (inputRef.current) toast.add({ title: `已${action}${rule.label}`, type: "success" });
    });
  }

  return (
    <div className="flex flex-col gap-2.5 rounded-lg border border-border/80 bg-card/60 p-3">
      <div className="flex flex-col gap-2 @min-[16rem]/inspector:flex-row @min-[16rem]/inspector:items-center @min-[16rem]/inspector:justify-between">
        <div className="flex min-w-0 items-center gap-2.5 @max-[16rem]/inspector:flex-wrap">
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
        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
          <Input
            ref={inputRef}
            id={`${idPrefix}-file`}
            type="file"
            tabIndex={-1}
            aria-label={`上传${rule.label}`}
            accept="image/png,image/jpeg,image/webp"
            hidden
            disabled={disabled || busy}
            onChange={({ currentTarget }) => {
              const file = currentTarget.files?.[0];
              currentTarget.value = "";
              void handleFile(file);
            }}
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
              onClick={() => {
                if (!active.current.busy) update({ change: { asset: null, version: ownVersion } });
              }}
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
        onOpenChange={(open) => {
          if (!open && !active.current.busy) update({ change: null });
        }}
        title={`立即${action}${rule.label}？`}
        description={
          (ownerType === "site" ? "本站买家刷新付款页后即可看到变化。" :
            ownerType === "defaults" ? "仅更新默认预览，新网站不会复制这张图片。" : "变更会影响使用该素材的所有网站。") +
          (removing && ownerType === "site" && kind !== "support_qr"
            ? "如有对应的主题图片，将恢复使用该图片。"
            : "") +
          "放弃草稿不会撤销此操作。"
        }
        confirmLabel={`立即${action}`}
        destructive={removing}
        pending={busy}
        confirmDisabled={disabled || (!removing && !preview)}
        onConfirm={handlePublish}
      >
        {preview && (
          <img
            alt={`即将${action}的${rule.label}`}
            src={preview}
            className="mx-auto max-h-[32dvh] max-w-full rounded-md object-contain"
          />
        )}
      </ConfirmDialog>

      {kind === "banner" && (
        <div className="flex flex-wrap items-center justify-between gap-2 border-t border-border/60 pt-2">
          <span className="text-xs text-muted-foreground">横幅高度</span>
          <div className="inline-flex max-w-full flex-wrap rounded-md border border-border bg-muted/40 p-0.5">
            {CHECKOUT_BANNER_HEIGHTS.map((h) => (
              <Button
                key={h}
                type="button"
                variant="ghost"
                size="xs"
                disabled={disabled}
                aria-pressed={display.checkout_banner_height === h}
                onClick={() => onChange({ checkout_banner_height: h })}
                className={cn(
                  "h-auto rounded px-2 py-0.5 text-[11px] font-medium transition-colors",
                  display.checkout_banner_height === h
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

      {kind === "background" && previewUrl && (
        <div className="grid grid-cols-2 gap-3 border-t border-border/60 pt-2">
          {([
            ["blur", "毛玻璃模糊", "px", CHECKOUT_BG_BLUR_MIN, CHECKOUT_BG_BLUR_MAX],
            ["overlay", "遮罩浓度", "%", CHECKOUT_BG_OVERLAY_MIN, CHECKOUT_BG_OVERLAY_MAX],
          ] as const).map(([name, label, unit, min, max]) => {
            const field = `checkout_bg_${name}` as const;
            const id = `${idPrefix}-${name}`;
            return (
              <Field key={name} className="gap-1">
                <FieldLabel
                  htmlFor={id}
                  className="flex items-center justify-between text-[11px] font-normal text-muted-foreground"
                >
                  <span>{label}</span>
                  <span className="font-mono text-foreground tabular-nums">{display[field]}{unit}</span>
                </FieldLabel>
                <Input
                  id={id}
                  type="range"
                  min={min}
                  max={max}
                  value={display[field]}
                  disabled={disabled}
                  onChange={(e) => onChange({ [field]: Number(e.target.value) })}
                  className="h-5 border-0 bg-transparent px-0 py-0 accent-foreground shadow-none focus-visible:ring-0"
                />
              </Field>
            );
          })}
        </div>
      )}

      {kind === "support_qr" && (
        <Field className="border-t border-border/60 pt-2">
          <FieldLabel htmlFor={`${idPrefix}-qr-label`} className="text-xs">
            页脚客服按钮文字
          </FieldLabel>
          <Input
            id={`${idPrefix}-qr-label`}
            value={display.checkout_support_qr_label ?? ""}
            disabled={disabled}
            maxLength={CHECKOUT_SUPPORT_QR_LABEL_MAX_LENGTH}
            placeholder="扫码联系客服"
            className="h-8 text-xs"
            onChange={(e) => onChange({ checkout_support_qr_label: e.target.value || null })}
          />
        </Field>
      )}
    </div>
  );
}
