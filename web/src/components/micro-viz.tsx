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

/**
 * Compact pure-SVG monochrome sparkline for KPI cards (zero Recharts overhead,
 * zero inline styles, crisp non-scaling stroke).
 */
export function MiniSparkline({
  values,
  className,
  strokeClassName = "stroke-foreground/75",
  fillClassName = "fill-foreground/8",
  highlightLast = false,
}: {
  values: ReadonlyArray<number>;
  className?: string;
  strokeClassName?: string;
  fillClassName?: string;
  highlightLast?: boolean;
}) {
  if (values.length < 2) return null;
  const w = 120;
  const h = 28;
  const padY = 3;
  const padX = 2;
  const min = Math.min(...values);
  const max = Math.max(...values);
  const span = max - min;
  const step = (w - padX * 2) / (values.length - 1);

  const pts = values.map((v, i) => {
    const x = padX + i * step;
    const norm = span > 0 ? (v - min) / span : 0.5;
    const y = h - padY - norm * (h - padY * 2);
    return { x: Number(x.toFixed(2)), y: Number(y.toFixed(2)) };
  });

  const lineD = pts.map((p, i) => `${i === 0 ? "M" : "L"}${p.x} ${p.y}`).join(" ");
  const areaD = `${lineD} L${pts[pts.length - 1]!.x} ${h} L${pts[0]!.x} ${h} Z`;
  const last = pts[pts.length - 1]!;

  return (
    <svg
      viewBox={`0 0 ${w} ${h}`}
      preserveAspectRatio="none"
      aria-hidden="true"
      className={cn("block h-7 w-full shrink-0", className)}
    >
      <path d={areaD} className={fillClassName} />
      <path
        d={lineD}
        fill="none"
        strokeWidth={1.5}
        strokeLinecap="round"
        strokeLinejoin="round"
        vectorEffect="non-scaling-stroke"
        className={strokeClassName}
      />
      {highlightLast && (
        <circle cx={last.x} cy={last.y} r={2} className="fill-foreground" />
      )}
    </svg>
  );
}
