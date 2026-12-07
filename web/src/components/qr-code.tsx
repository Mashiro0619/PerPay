import { useMemo } from "react";
import { encode } from "uqr";
import { cn } from "cn";

/** Pure React `<svg>` QR renderer powered by `uqr` (no `dangerouslySetInnerHTML`, CSP safe). */
export function QrCode({
  value,
  label = "二维码",
  border = 2,
  decorative = false,
  className,
}: {
  value: string;
  label?: string;
  border?: number;
  /** When embedded inside an already-labeled interactive Button, avoid nested img role & hit interception. */
  decorative?: boolean;
  className?: string;
}) {
  const encoded = useMemo(() => {
    if (!value) return null;
    try {
      const qr = encode(value, { ecc: "M", boostEcc: true, border });
      const commands: string[] = [];
      for (let y = 0; y < qr.size; y += 1) {
        const row = qr.data[y];
        if (!row) continue;
        let runStart = -1;
        for (let x = 0; x <= qr.size; x += 1) {
          const dark = x < qr.size && Boolean(row[x]);
          if (dark && runStart === -1) {
            runStart = x;
          } else if (!dark && runStart !== -1) {
            commands.push(`M${runStart} ${y}h${x - runStart}v1h-${x - runStart}z`);
            runStart = -1;
          }
        }
      }
      return { size: qr.size, path: commands.join("") };
    } catch {
      return null;
    }
  }, [value, border]);

  if (!encoded) {
    return (
      <div
        role={decorative ? undefined : "img"}
        aria-label={decorative ? undefined : label}
        aria-hidden={decorative || undefined}
        className={cn(
          "flex items-center justify-center rounded-lg border bg-muted text-xs text-muted-foreground",
          decorative && "pointer-events-none",
          className,
        )}
      >
        无法生成二维码
      </div>
    );
  }

  return (
    <svg
      role={decorative ? undefined : "img"}
      aria-label={decorative ? undefined : label}
      aria-hidden={decorative || undefined}
      viewBox={`0 0 ${encoded.size} ${encoded.size}`}
      shapeRendering="crispEdges"
      className={cn("rounded-lg bg-white", decorative && "pointer-events-none", className)}
    >
      <rect width={encoded.size} height={encoded.size} fill="#ffffff" />
      <path d={encoded.path} fill="#171717" />
    </svg>
  );
}
