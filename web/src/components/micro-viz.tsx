import { cn } from "cn";

/** Single-value CSP-safe horizontal share bar (e.g. site revenue share / daily peak ratio). */
export function ShareBar({
  ratio,
  height = 4,
  barClassName = "fill-foreground",
  className,
}: {
  /** Normalized share in [0, 1]. Non-zero small shares receive a 2% visual floor. */
  ratio: number;
  height?: 4 | 6;
  barClassName?: string;
  className?: string;
}) {
  const clamped = Number.isFinite(ratio) ? Math.max(0, Math.min(1, ratio)) : 0;
  const width = clamped > 0 ? Math.max(2, clamped * 100) : 0;
  return (
    <svg
      viewBox={`0 0 100 ${height}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={cn("block w-full overflow-hidden rounded-full", height === 4 ? "h-1" : "h-1.5", className)}
    >
      <rect x={0} y={0} width={100} height={height} rx={0.8} className="fill-muted" />
      {width > 0 && (
        <rect x={0} y={0} width={width} height={height} rx={0.8} className={barClassName} />
      )}
    </svg>
  );
}
