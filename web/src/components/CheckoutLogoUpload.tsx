import { useEffect, useId, useRef, useState } from "react";
import { Trash2, Upload, WalletCards } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@/components/ui/field";
import { cn } from "@/lib/utils";
import {
  CHECKOUT_LOGO_MAX_BYTES,
  decodeCheckoutLogoPng,
} from "../../../src/shared/checkout-logo";

const LOGO_RENDER_SIZES = [128, 96, 64] as const;
const LOGO_SOURCE_MAX_BYTES = 10 * 1024 * 1024;

function bytesToBase64(bytes: Uint8Array): string {
  let binary = "";
  const chunk = 0x4000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

async function canvasToPngBytes(canvas: HTMLCanvasElement): Promise<Uint8Array | null> {
  return new Promise((resolve) => {
    canvas.toBlob(
      (blob) => {
        if (!blob) {
          resolve(null);
          return;
        }
        void blob
          .arrayBuffer()
          .then((buffer) => resolve(new Uint8Array(buffer)))
          .catch(() => resolve(null));
      },
      "image/png",
    );
  });
}

async function encodeLocalImageToCheckoutLogoBase64(
  file: File,
): Promise<{ readonly base64: string } | { readonly error: string }> {
  const allowedTypes = new Set(["image/png", "image/jpeg", "image/webp"]);
  if (file.type && !allowedTypes.has(file.type.toLowerCase())) {
    return { error: "仅支持 PNG、JPG 或 WebP 格式图片（不支持 SVG）。" };
  }
  if (file.size > LOGO_SOURCE_MAX_BYTES) {
    return { error: "图片文件超过 10 MB，请先缩小后再上传。" };
  }
  if (typeof createImageBitmap !== "function") {
    return { error: "当前浏览器不支持本地图片处理，请更换较新的浏览器重试。" };
  }

  let bitmap: ImageBitmap;
  try {
    bitmap = await createImageBitmap(file);
  } catch {
    return { error: "无法读取该图片文件，请确认图片未损坏。" };
  }

  try {
    const srcSize = Math.min(bitmap.width, bitmap.height);
    if (srcSize < 16) {
      return { error: "图片尺寸过小，请上传至少 16×16 像素的清晰图标。" };
    }
    const sx = Math.floor((bitmap.width - srcSize) / 2);
    const sy = Math.floor((bitmap.height - srcSize) / 2);

    for (const targetSize of LOGO_RENDER_SIZES) {
      const canvas = document.createElement("canvas");
      canvas.width = targetSize;
      canvas.height = targetSize;
      const ctx = canvas.getContext("2d");
      if (!ctx) return { error: "当前浏览器无法初始化画布。" };
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = "high";
      ctx.clearRect(0, 0, targetSize, targetSize);
      ctx.drawImage(bitmap, sx, sy, srcSize, srcSize, 0, 0, targetSize, targetSize);
      const bytes = await canvasToPngBytes(canvas);
      if (!bytes) continue;
      if (bytes.byteLength <= CHECKOUT_LOGO_MAX_BYTES) {
        const base64 = bytesToBase64(bytes);
        if (decodeCheckoutLogoPng(base64)) {
          return { base64 };
        }
      }
    }
    return { error: "压缩后图片仍超过 24 KB，请选择更简洁的 Logo 图片。" };
  } finally {
    bitmap.close();
  }
}

/**
 * Renders a validated PNG Base64 onto a <canvas> without data:/blob: <img> sources,
 * keeping admin draft previews 100% compatible with img-src 'self'.
 */
export function CheckoutLogoCanvas({
  base64,
  size = 32,
  className,
}: {
  base64: string;
  size?: number;
  className?: string;
}) {
  const canvasRef = useRef<HTMLCanvasElement>(null);

  useEffect(() => {
    let cancelled = false;
    const canvas = canvasRef.current;
    if (!canvas) return;
    const bytes = decodeCheckoutLogoPng(base64);
    if (!bytes || typeof createImageBitmap !== "function") return;
    const blob = new Blob([new Uint8Array(bytes)], { type: "image/png" });
    void createImageBitmap(blob)
      .then((bitmap) => {
        try {
          if (cancelled || !canvasRef.current) return;
          const ctx = canvasRef.current.getContext("2d");
          if (!ctx) return;
          ctx.clearRect(0, 0, size * 2, size * 2);
          ctx.imageSmoothingEnabled = true;
          ctx.imageSmoothingQuality = "high";
          ctx.drawImage(bitmap, 0, 0, size * 2, size * 2);
        } finally {
          bitmap.close();
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [base64, size]);

  return (
    <canvas
      ref={canvasRef}
      width={size * 2}
      height={size * 2}
      aria-hidden="true"
      data-checkout-logo-canvas
      className={cn("block size-full object-cover", className)}
    />
  );
}

export function CheckoutLogoUpload({
  value,
  disabled,
  error,
  active,
  resetToken = 0,
  onFocus,
  onChange,
  onProcessingChange,
}: {
  value: string | null;
  disabled?: boolean;
  error?: string;
  active?: boolean;
  resetToken?: number;
  onFocus?: () => void;
  onChange: (next: string | null) => void;
  onProcessingChange?: (processing: boolean) => void;
}) {
  const fieldId = useId();
  const inputRef = useRef<HTMLInputElement>(null);
  const uploadGenRef = useRef(0);
  const disabledRef = useRef(Boolean(disabled));
  disabledRef.current = Boolean(disabled);
  const onChangeRef = useRef(onChange);
  onChangeRef.current = onChange;
  const onProcessingChangeRef = useRef(onProcessingChange);
  onProcessingChangeRef.current = onProcessingChange;
  const [processing, setProcessing] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);
  const combinedError = localError ?? error;
  const hintId = `${fieldId}-hint`;
  const errorId = `${fieldId}-error`;

  function updateProcessing(next: boolean) {
    setProcessing(next);
    onProcessingChangeRef.current?.(next);
  }

  useEffect(() => {
    uploadGenRef.current += 1;
    setLocalError(null);
    updateProcessing(false);
    if (inputRef.current) inputRef.current.value = "";
  }, [value, error, resetToken]);

  useEffect(
    () => () => {
      uploadGenRef.current += 1;
      onProcessingChangeRef.current?.(false);
    },
    [],
  );

  async function handleFile(file: File | null | undefined) {
    if (!file || disabledRef.current) return;
    const gen = ++uploadGenRef.current;
    setLocalError(null);
    updateProcessing(true);
    try {
      const outcome = await encodeLocalImageToCheckoutLogoBase64(file);
      if (uploadGenRef.current !== gen || disabledRef.current) return;
      if ("error" in outcome) {
        setLocalError(outcome.error);
        return;
      }
      onChangeRef.current(outcome.base64);
    } finally {
      if (uploadGenRef.current === gen) {
        updateProcessing(false);
      }
      if (inputRef.current) inputRef.current.value = "";
    }
  }

  return (
    <Field
      data-invalid={!!combinedError}
      data-disabled={disabled || undefined}
      className={cn(
        "checkout-studio-field",
        active && "checkout-studio-field-active",
      )}
    >
      <FieldLabel htmlFor={fieldId}>商户 Logo</FieldLabel>
      <div className="flex items-center gap-3 rounded-xl border border-border/80 bg-muted/30 p-2.5">
        <div
          className="checkout-preview-brand-mark size-11! shrink-0 overflow-hidden rounded-xl"
          data-logo-preview-thumb
        >
          {value ? (
            <CheckoutLogoCanvas base64={value} size={44} />
          ) : (
            <WalletCards className="size-5 text-muted-foreground" aria-hidden="true" />
          )}
        </div>
        <div className="relative flex min-w-0 flex-1 flex-wrap items-center gap-2">
          <Input
            ref={inputRef}
            id={`${fieldId}-file`}
            type="file"
            accept="image/png,image/jpeg,image/webp"
            tabIndex={-1}
            aria-hidden="true"
            className="sr-only w-px! min-w-0! border-0! p-0!"
            disabled={disabled || processing}
            onChange={(event) => void handleFile(event.target.files?.[0])}
          />
          <Button
            id={fieldId}
            type="button"
            variant="outline"
            size="sm"
            data-studio-control="checkout_logo_png_base64"
            disabled={disabled || processing}
            aria-invalid={!!combinedError || undefined}
            aria-describedby={
              [hintId, combinedError && errorId].filter(Boolean).join(" ")
            }
            onFocus={onFocus}
            onClick={() => {
              onFocus?.();
              inputRef.current?.click();
            }}
          >
            <Upload aria-hidden="true" data-icon="inline-start" />
            {processing ? "正在压缩…" : value ? "更换 Logo" : "上传 Logo"}
          </Button>
          {value && (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              className="text-muted-foreground hover:text-foreground"
              disabled={disabled || processing}
              onFocus={onFocus}
              onClick={() => {
                uploadGenRef.current += 1;
                updateProcessing(false);
                setLocalError(null);
                onChangeRef.current(null);
              }}
            >
              <Trash2 aria-hidden="true" data-icon="inline-start" />
              恢复默认
            </Button>
          )}
        </div>
      </div>
      <FieldDescription id={hintId}>
        支持 PNG / JPG / WebP，浏览器自动裁切压缩为 128×128 方形 PNG（≤ 24 KB），同步作为收银台顶栏与标签页图标。
      </FieldDescription>
      {combinedError && <FieldError id={errorId}>{combinedError}</FieldError>}
    </Field>
  );
}
