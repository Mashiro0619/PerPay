import { cn } from "cn";

export interface ProportionalSegment {
  readonly key: string;
  readonly label: string;
  readonly value: number;
  readonly className: string;
}

/**
 * Pure SVG stacked proportional bar — 100% CSP-safe (`style-src-attr 'none'`),
 * pixel-exact to sub-percent precision, with optional subtle gap between active segments.
 */
export function ProportionalBar({
  segments,
  height = 6,
  ariaLabel,
  className,
}: {
  segments: ReadonlyArray<ProportionalSegment>;
  height?: 4 | 6 | 8;
  ariaLabel?: string;
  className?: string;
}) {
  const active = segments.filter((s) => s.value > 0);
  const total = active.reduce((sum, s) => sum + s.value, 0);
  const viewW = 200;
  const viewH = height;
  const radius = height / 2;
  const gap = active.length > 1 ? 1.8 : 0;
  const usable = Math.max(0, viewW - gap * Math.max(0, active.length - 1));

  let cursor = 0;
  const rects = active.map((seg, idx) => {
    const rawW = total > 0 ? (seg.value / total) * usable : 0;
    const isLast = idx === active.length - 1;
    const w = isLast ? Math.max(1.2, viewW - cursor) : Math.max(1.2, rawW);
    const x = cursor;
    cursor += w + gap;
    return { seg, x, w: Math.min(w, Math.max(0, viewW - x)) };
  });

  const heightCls = height === 4 ? "h-1" : height === 8 ? "h-2" : "h-1.5";

  return (
    <svg
      viewBox={`0 0 ${viewW} ${viewH}`}
      preserveAspectRatio="none"
      role={ariaLabel ? "img" : undefined}
      aria-label={ariaLabel}
      aria-hidden={ariaLabel ? undefined : true}
      className={cn("block w-full overflow-hidden rounded-full", heightCls, className)}
    >
      <rect x={0} y={0} width={viewW} height={viewH} rx={radius} className="fill-muted" />
      {rects.map(({ seg, x, w }) => (
        <rect
          key={seg.key}
          x={x}
          y={0}
          width={w}
          height={viewH}
          rx={active.length === 1 ? radius : 1}
          className={seg.className}
        >
          <title>{`${seg.label}：${seg.value}`}</title>
        </rect>
      ))}
    </svg>
  );
}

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
