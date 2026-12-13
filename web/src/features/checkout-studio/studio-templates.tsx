import { useId } from "react";
import type { CheckoutDesktopLayout, CheckoutStylePreset } from "../../../../src/shared/checkout-display";

/** Clean geometric scan viewfinder tile — unmistakable QR focal point with zero miniature aliasing noise. */
function ScanTile({
  x,
  y,
  size,
  ink,
  rounded,
  standeeAccent,
  borderColor,
}: {
  x: number;
  y: number;
  size: number;
  ink: string;
  rounded: boolean;
  standeeAccent?: string;
  borderColor: string;
}) {
  const capH = standeeAccent ? 4 : 0;
  const totalH = size + capH;
  const rx = rounded ? 2.4 : 1.2;
  const qy = y + capH;
  const clipId = useId();
  const pad = size * 0.19;
  const inner = size - pad * 2;
  const eye = inner * 0.34;
  const eyeRx = rounded ? 0.9 : 0.25;

  return (
    <g>
      <defs>
        <clipPath id={clipId}>
          <rect x={x} y={y} width={size} height={totalH} rx={rx} />
        </clipPath>
      </defs>
      <g clipPath={`url(#${clipId})`}>
        <rect x={x} y={y} width={size} height={totalH} fill="#ffffff" />
        {standeeAccent && (
          <>
            <rect x={x} y={y} width={size} height={capH} fill={standeeAccent} />
            <rect
              x={x + size * 0.28}
              y={y + 1.4}
              width={size * 0.44}
              height="1.2"
              rx="0.6"
              fill="#ffffff"
              opacity="0.9"
            />
          </>
        )}
        {/* Minimal 3-corner finder geometry + subtle center accent dot */}
        <g fill={ink} opacity="0.88">
          <rect
            x={x + pad}
            y={qy + pad}
            width={eye}
            height={eye}
            rx={eyeRx}
            fill="none"
            stroke={ink}
            strokeWidth="1.2"
          />
          <rect
            x={x + size - pad - eye}
            y={qy + pad}
            width={eye}
            height={eye}
            rx={eyeRx}
            fill="none"
            stroke={ink}
            strokeWidth="1.2"
          />
          <rect
            x={x + pad}
            y={qy + size - pad - eye}
            width={eye}
            height={eye}
            rx={eyeRx}
            fill="none"
            stroke={ink}
            strokeWidth="1.2"
          />
          <rect
            x={x + size - pad - eye}
            y={qy + size - pad - eye}
            width={eye * 0.55}
            height={eye * 0.55}
            rx={eyeRx}
          />
          <rect
            x={x + size - pad - eye * 0.42}
            y={qy + size - pad - eye * 0.42}
            width={eye * 0.42}
            height={eye * 0.42}
            rx={eyeRx}
            opacity="0.55"
          />
        </g>
      </g>
      <rect
        x={x}
        y={y}
        width={size}
        height={totalH}
        rx={rx}
        fill="none"
        stroke={borderColor}
        strokeWidth="0.7"
      />
    </g>
  );
}

/** Minimalist architectural specimen mirroring each preset's material, silhouette, and contrast rhythm. */
export function PresetThumbnail({ preset }: { preset: CheckoutStylePreset }) {
  const { patch, preview } = preset;
  const layout = patch.checkout_desktop_layout;
  const dark = Boolean(preview.dark);
  const { surface, card, pane, accent, ink } = preview;
  const secondary = preview.secondary ?? accent;
  const qrInk = patch.checkout_qr_fg_color ?? (dark ? "#111113" : ink);
  const roundedQr = patch.checkout_qr_dot_style === "rounded";
  const sharp = patch.checkout_corner_style === "sharp";
  const soft = patch.checkout_corner_style === "soft";
  const cardRx = sharp ? 2 : soft ? 6 : 4.5;
  const btnRx = patch.checkout_button_pill ? 2.6 : sharp ? 1 : soft ? 2.2 : 1.6;
  const stroke = dark ? "rgba(255,255,255,0.14)" : "rgba(15,23,42,0.09)";
  const subtle = dark ? "rgba(255,255,255,0.08)" : "rgba(15,23,42,0.07)";
  const qrBorder = dark ? "rgba(255,255,255,0.18)" : "rgba(15,23,42,0.12)";
  const surfaceStyle = patch.checkout_surface_style;

  const uid = useId();
  const gradId = `${uid}-g`;
  const glowId = `${uid}-l`;
  const glow2Id = `${uid}-l2`;
  const spotId = `${uid}-s`;
  const shadowId = `${uid}-sh`;
  const patternId = `${uid}-p`;
  const showcaseGridId = `${uid}-sg`;
  const clipId = `${uid}-c`;

  return (
    <svg viewBox="0 0 116 68" className="block size-full" aria-hidden="true">
      <defs>
        <linearGradient id={gradId} x1="0" y1="0" x2="1" y2="1">
          <stop offset="0%" stopColor={accent} />
          <stop offset="100%" stopColor={secondary} />
        </linearGradient>
        <radialGradient id={glowId} cx="20%" cy="6%" r="72%">
          <stop offset="0%" stopColor={accent} stopOpacity={dark ? 0.14 : 0.16} />
          <stop offset="100%" stopColor={accent} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={glow2Id} cx="86%" cy="92%" r="66%">
          <stop offset="0%" stopColor={secondary} stopOpacity={dark ? 0.1 : 0.13} />
          <stop offset="100%" stopColor={secondary} stopOpacity="0" />
        </radialGradient>
        <radialGradient id={spotId} cx="50%" cy="0%" r="74%">
          <stop offset="0%" stopColor="#ffffff" stopOpacity={dark ? 0.14 : 0.1} />
          <stop offset="100%" stopColor="#ffffff" stopOpacity="0" />
        </radialGradient>
        <filter id={shadowId} x="-18%" y="-18%" width="136%" height="146%">
          <feDropShadow
            dx="0"
            dy="2"
            stdDeviation="2.4"
            floodColor="#000000"
            floodOpacity={dark ? 0.55 : 0.12}
          />
        </filter>
        {surfaceStyle === "grid" && (
          <pattern id={patternId} width="7" height="7" patternUnits="userSpaceOnUse">
            <path
              d="M7 0H0V7"
              fill="none"
              stroke={dark ? "#ffffff" : "#0f172a"}
              strokeOpacity={dark ? 0.08 : 0.06}
              strokeWidth="0.55"
            />
          </pattern>
        )}
        {layout === "showcase" && (
          <pattern id={showcaseGridId} width="7" height="7" patternUnits="userSpaceOnUse">
            <path
              d="M7 0H0V7"
              fill="none"
              stroke="#ffffff"
              strokeOpacity="0.065"
              strokeWidth="0.5"
            />
          </pattern>
        )}
        {surfaceStyle === "dots" && (
          <pattern id={patternId} width="6" height="6" patternUnits="userSpaceOnUse">
            <circle
              cx="3"
              cy="3"
              r="0.55"
              fill={dark ? "#ffffff" : "#1c1917"}
              fillOpacity={dark ? 0.12 : 0.14}
            />
          </pattern>
        )}
        {layout === "card" && (
          <clipPath id={clipId}>
            <rect x="11" y="7" width="94" height="54" rx={cardRx} />
          </clipPath>
        )}
        {layout === "cashier" && (
          <clipPath id={clipId}>
            <rect x="27" y="4" width="62" height="60" rx={cardRx} />
          </clipPath>
        )}
        {layout === "compact" && (
          <clipPath id={clipId}>
            <rect x="29" y="9" width="58" height="54" rx={cardRx} />
          </clipPath>
        )}
      </defs>

      <rect width="116" height="68" fill={surface} />
      {(surfaceStyle === "tinted" || surfaceStyle === "mesh" || surfaceStyle === "gradient") &&
        layout !== "split" && (
          <>
            <rect width="116" height="68" fill={`url(#${glowId})`} />
            {surfaceStyle === "mesh" && <rect width="116" height="68" fill={`url(#${glow2Id})`} />}
          </>
        )}
      {(surfaceStyle === "grid" || surfaceStyle === "dots") && layout !== "split" && (
        <rect width="116" height="68" fill={`url(#${patternId})`} />
      )}
      {surfaceStyle === "grid" && dark && <rect width="116" height="68" fill={`url(#${spotId})`} />}

      {/* 1. SPLIT: Pure Swiss 50/50 architectural monochrome */}
      {layout === "split" && (
        <>
          <rect width="58" height="68" fill={pane} />
          <rect x="58" width="58" height="68" fill={card} />
          <line x1="58" y1="0" x2="58" y2="68" stroke={stroke} strokeWidth="0.8" />
          <rect x="10" y="9" width="4.5" height="4.5" rx="1.2" fill={ink} opacity="0.2" />
          <rect x="16.5" y="10.2" width="11" height="2" rx="1" fill={ink} opacity="0.58" />
          <rect x="10" y="27" width="22" height="2.8" rx="1.4" fill={ink} opacity="0.72" />
          <rect x="10" y="33.5" width="32" height="1.8" rx="0.9" fill={ink} opacity="0.26" />
          <rect x="10" y="40.5" width="18" height="2" rx="1" fill={ink} opacity="0.46" />
          <g transform="translate(87 13)">
            <rect x="-10" y="0" width="20" height="3.2" rx="1.6" fill={ink} opacity="0.86" />
            <ScanTile x={-11} y={7.5} size={22} ink={qrInk} rounded={roundedQr} borderColor={qrBorder} />
            <rect x="-15" y="35" width="30" height="5.2" rx={btnRx} fill={accent} />
          </g>
        </>
      )}

      {/* 2. CARD (Alabaster Dual Card): Balanced book-ended two-column card */}
      {layout === "card" && (
        <g filter={`url(#${shadowId})`}>
          <g clipPath={`url(#${clipId})`}>
            <rect x="11" y="7" width="94" height="54" fill={card} />
            <rect x="11" y="16.5" width="40" height="44.5" fill={pane} />
            <line x1="11" y1="16.5" x2="105" y2="16.5" stroke={subtle} strokeWidth="0.7" />
            <line x1="51" y1="16.5" x2="51" y2="61" stroke={subtle} strokeWidth="0.7" />
            <rect x="16.5" y="10.5" width="14" height="2.2" rx="1.1" fill={ink} opacity="0.72" />
            <rect x="16.5" y="22.5" width="21" height="2.4" rx="1.2" fill={ink} opacity="0.76" />
            <rect x="16.5" y="27.5" width="26" height="1.6" rx="0.8" fill={ink} opacity="0.26" />
            <line x1="16.5" y1="47.5" x2="45" y2="47.5" stroke={subtle} strokeWidth="0.65" />
            <rect x="16.5" y="51" width="14" height="1.8" rx="0.9" fill={ink} opacity="0.4" />
            <rect x="35" y="51" width="10" height="2" rx="1" fill={ink} opacity="0.74" />
            <g transform="translate(78 21.5)">
              <rect x="-9.5" y="0" width="19" height="2.8" rx="1.4" fill={ink} opacity="0.9" />
              <ScanTile x={-9.5} y={6} size={19} ink={qrInk} rounded={roundedQr} borderColor={qrBorder} />
              <rect x="-14" y="29" width="28" height="4.8" rx={btnRx} fill={accent} />
            </g>
          </g>
          <rect x="11" y="7" width="94" height="54" rx={cardRx} fill="none" stroke={stroke} strokeWidth="0.8" />
          {dark && (
            <line
              x1={11 + cardRx}
              y1="7.6"
              x2={105 - cardRx}
              y2="7.6"
              stroke="#ffffff"
              strokeOpacity="0.16"
              strokeWidth="0.7"
            />
          )}
        </g>
      )}

      {/* 3. CASHIER (Clean Modern Azure): Neutral top bar + clean QR + crisp blue CTA */}
      {layout === "cashier" && (
        <g filter={`url(#${shadowId})`}>
          <g clipPath={`url(#${clipId})`}>
            <rect x="27" y="4" width="62" height="60" fill={card} />
            <line x1="27" y1="12.5" x2="89" y2="12.5" stroke={subtle} strokeWidth="0.65" />
            <rect x="32" y="6.8" width="3.5" height="3.5" rx="0.9" fill={ink} opacity="0.2" />
            <rect x="37.5" y="7.5" width="13" height="2" rx="1" fill={ink} opacity="0.68" />
            <rect x="49.5" y="16" width="17" height="2.6" rx="1.3" fill={ink} opacity="0.85" />
            <ScanTile
              x={48}
              y={21.5}
              size={20}
              ink={qrInk}
              rounded={roundedQr}
              standeeAccent={patch.checkout_qr_frame_style === "standee" ? accent : undefined}
              borderColor={patch.checkout_qr_frame_style === "standee" ? accent : qrBorder}
            />
            <rect x="42" y="46.5" width="32" height="5" rx={btnRx} fill={accent} />
            <rect x="33" y="54.5" width="50" height="6" rx="2" fill={pane} />
          </g>
          <rect x="27" y="4" width="62" height="60" rx={cardRx} fill="none" stroke={stroke} strokeWidth="0.8" />
        </g>
      )}

      {/* 4. RECEIPT (Editorial Paper Ticket): True perforated semicircular notches */}
      {layout === "receipt" && (
        <g filter={`url(#${shadowId})`}>
          <path
            d="M31 4H85V45A3.8 3.8 0 0 0 85 52.6V64H31V52.6A3.8 3.8 0 0 0 31 45Z"
            fill={card}
            stroke={stroke}
            strokeWidth="0.8"
          />
          <rect x="31" y="4" width="54" height="1.8" fill={accent} />
          <line x1="31" y1="7.4" x2="85" y2="7.4" stroke={ink} strokeOpacity="0.16" strokeWidth="0.55" />
          <rect x="48" y="10.2" width="20" height="2" rx="1" fill={ink} opacity="0.72" />
          <ScanTile x={48} y={15.5} size={19.5} ink={qrInk} rounded={roundedQr} borderColor={qrBorder} />
          <rect x="43" y="38.5" width="30" height="4.6" rx={btnRx} fill={accent} />
          <line
            x1="36"
            y1="48.8"
            x2="80"
            y2="48.8"
            stroke={ink}
            strokeOpacity="0.28"
            strokeWidth="0.8"
            strokeDasharray="2 1.7"
          />
          <rect x="38" y="54.5" width="18" height="1.8" rx="0.9" fill={ink} opacity="0.4" />
          <rect x="66" y="54.5" width="12" height="1.8" rx="0.9" fill={ink} opacity="0.65" />
        </g>
      )}

      {/* 5. SHOWCASE (Editorial Two-Tone Gallery): Obsidian micro-grid hero + floating white island */}
      {layout === "showcase" && (
        <>
          <rect width="56" height="68" fill={`url(#${gradId})`} />
          <rect width="56" height="68" fill={`url(#${showcaseGridId})`} />
          <rect x="9" y="15" width="5.5" height="5.5" rx="1.4" fill="#ffffff" opacity="0.9" />
          <rect x="17" y="16.6" width="15" height="2.2" rx="1.1" fill="#ffffff" opacity="0.85" />
          <rect x="9" y="28" width="28" height="3.4" rx="1.7" fill="#ffffff" opacity="0.94" />
          <rect x="9" y="35" width="34" height="1.8" rx="0.9" fill="#ffffff" opacity="0.38" />
          <rect x="9" y="44" width="16" height="1.8" rx="0.9" fill="#ffffff" opacity="0.45" />
          <rect x="33" y="44" width="12" height="1.8" rx="0.9" fill="#ffffff" opacity="0.72" />
          <g filter={`url(#${shadowId})`}>
            <rect x="64" y="8" width="44" height="52" rx={cardRx} fill={card} stroke={stroke} strokeWidth="0.75" />
            <g transform="translate(86 14)">
              <rect x="-9" y="0" width="18" height="2.8" rx="1.4" fill={ink} opacity="0.86" />
              <ScanTile x={-10} y={6} size={20} ink={qrInk} rounded={roundedQr} borderColor={qrBorder} />
              <rect x="-14" y="31" width="28" height="5" rx={btnRx} fill={accent} />
            </g>
          </g>
        </>
      )}

      {/* 6. COMPACT (Carbon Dark / Focused Single Card): Aligned top brand + centered card */}
      {layout === "compact" && (
        <g>
          <rect x="30" y="3.5" width="3.2" height="3.2" rx="0.8" fill={ink} opacity="0.3" />
          <rect x="35" y="4.3" width="11" height="1.7" rx="0.85" fill={ink} opacity="0.62" />
          <g filter={`url(#${shadowId})`}>
            <g clipPath={`url(#${clipId})`}>
              <rect x="29" y="9" width="58" height="54" fill={card} />
              <rect x="49" y="13.5" width="18" height="2.4" rx="1.2" fill={ink} opacity="0.88" />
              <ScanTile
                x={48}
                y={19}
                size={20}
                ink={qrInk}
                rounded={roundedQr}
                borderColor={patch.checkout_qr_frame_style === "accent" ? accent : qrBorder}
              />
              <rect x="43" y="42.5" width="30" height="4.6" rx={btnRx} fill={accent} />
              <rect x="34.5" y="50.5" width="47" height="8" rx="2.2" fill={pane} stroke={subtle} strokeWidth="0.6" />
              <rect x="38" y="53.8" width="16" height="1.6" rx="0.8" fill={ink} opacity="0.42" />
              <rect x="66" y="53.8" width="11.5" height="1.6" rx="0.8" fill={ink} opacity="0.72" />
            </g>
            <rect x="29" y="9" width="58" height="54" rx={cardRx} fill="none" stroke={stroke} strokeWidth="0.8" />
            {dark && (
              <line
                x1={29 + cardRx}
                y1="9.6"
                x2={87 - cardRx}
                y2="9.6"
                stroke="#ffffff"
                strokeOpacity="0.16"
                strokeWidth="0.7"
              />
            )}
          </g>
        </g>
      )}
    </svg>
  );
}

/** Crisp architectural wireframe icon for each of the 8 checkout layouts. */
export function LayoutWireframe({ layout }: { layout: CheckoutDesktopLayout }) {
  if (layout === "showcase") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="1" y="1" width="62" height="38" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.28" />
          <rect x="2" y="2" width="28" height="36" rx="3" fill="currentColor" fillOpacity="0.42" />
          <rect x="6" y="10" width="16" height="3.5" rx="1.5" fill="var(--background)" fillOpacity="0.88" />
          <rect x="6" y="17" width="19" height="2.5" rx="1" fill="var(--background)" fillOpacity="0.48" />
          <rect x="35" y="6" width="23" height="28" rx="3.5" fill="none" stroke="currentColor" strokeOpacity="0.45" />
          <rect x="41" y="11" width="11" height="11" rx="2" fill="currentColor" fillOpacity="0.32" />
          <rect x="39" y="25" width="15" height="4" rx="2" fill="currentColor" fillOpacity="0.55" />
        </svg>
      </span>
    );
  }
  if (layout === "terminal") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="4" y="3" width="56" height="34" rx="2" fill="none" stroke="currentColor" strokeOpacity="0.42" />
          <line x1="4" y1="10" x2="60" y2="10" stroke="currentColor" strokeOpacity="0.3" />
          <circle cx="9" cy="6.5" r="1.5" fill="currentColor" fillOpacity="0.7" />
          <line x1="30" y1="10" x2="30" y2="37" stroke="currentColor" strokeOpacity="0.25" />
          <rect x="8" y="15" width="16" height="2.5" rx="0.5" fill="currentColor" fillOpacity="0.38" />
          <rect x="8" y="21" width="12" height="2" rx="0.5" fill="currentColor" fillOpacity="0.22" />
          <rect x="39" y="14" width="12" height="12" rx="1" fill="currentColor" fillOpacity="0.35" />
          <rect x="35" y="29" width="20" height="4" rx="1" fill="currentColor" fillOpacity="0.55" />
        </svg>
      </span>
    );
  }
  if (layout === "cashier") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="11" y="2" width="42" height="36" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.34" />
          <rect x="11" y="2" width="42" height="2.5" rx="1" fill="currentColor" fillOpacity="0.6" />
          <line x1="12" y1="10" x2="52" y2="10" stroke="currentColor" strokeOpacity="0.2" />
          <rect x="26" y="13" width="12" height="12" rx="2" fill="currentColor" fillOpacity="0.38" />
          <rect x="21" y="27" width="22" height="3.5" rx="1.75" fill="currentColor" fillOpacity="0.55" />
          <rect x="16" y="33" width="32" height="3" rx="1" fill="currentColor" fillOpacity="0.16" />
        </svg>
      </span>
    );
  }
  if (layout === "split") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="1" y="1" width="62" height="38" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.28" />
          <rect x="2" y="2" width="29" height="36" rx="3" fill="currentColor" fillOpacity="0.09" />
          <line x1="32" y1="2" x2="32" y2="38" stroke="currentColor" strokeOpacity="0.22" />
          <rect x="7" y="12" width="16" height="3" rx="1" fill="currentColor" fillOpacity="0.35" />
          <rect x="7" y="18" width="12" height="2" rx="1" fill="currentColor" fillOpacity="0.2" />
          <rect x="41" y="10" width="14" height="14" rx="2" fill="currentColor" fillOpacity="0.35" />
          <rect x="39" y="27" width="18" height="4" rx="1.5" fill="currentColor" fillOpacity="0.5" />
        </svg>
      </span>
    );
  }
  if (layout === "banner") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="6" y="3" width="52" height="34" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.28" />
          <rect x="7" y="4" width="50" height="10" rx="3" fill="currentColor" fillOpacity="0.45" />
          <rect x="10" y="18" width="16" height="3" rx="1" fill="currentColor" fillOpacity="0.3" />
          <rect x="10" y="23" width="12" height="2" rx="1" fill="currentColor" fillOpacity="0.2" />
          <rect x="38" y="17" width="12" height="11" rx="1.5" fill="currentColor" fillOpacity="0.35" />
          <rect x="36" y="30" width="16" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.5" />
        </svg>
      </span>
    );
  }
  if (layout === "card") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="7" y="4" width="50" height="32" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.32" />
          <line x1="8" y1="11" x2="56" y2="11" stroke="currentColor" strokeOpacity="0.2" />
          <rect x="8" y="12" width="21" height="23" fill="currentColor" fillOpacity="0.08" />
          <rect x="11" y="17" width="13" height="2.5" rx="1" fill="currentColor" fillOpacity="0.3" />
          <rect x="37" y="15" width="12" height="11" rx="1.5" fill="currentColor" fillOpacity="0.35" />
          <rect x="35" y="29" width="16" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.5" />
        </svg>
      </span>
    );
  }
  if (layout === "receipt") {
    return (
      <span className="block h-10 w-full">
        <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
          <rect x="18" y="3" width="28" height="34" rx="2" fill="none" stroke="currentColor" strokeOpacity="0.35" />
          <rect x="18" y="3" width="28" height="3" fill="currentColor" fillOpacity="0.55" />
          <rect x="26" y="9" width="12" height="11" rx="1.5" fill="currentColor" fillOpacity="0.35" />
          <line x1="21" y1="24" x2="43" y2="24" stroke="currentColor" strokeDasharray="2 2" strokeOpacity="0.45" />
          <rect x="22" y="28" width="20" height="2" rx="1" fill="currentColor" fillOpacity="0.28" />
          <rect x="22" y="32" width="14" height="2" rx="1" fill="currentColor" fillOpacity="0.2" />
        </svg>
      </span>
    );
  }
  return (
    <span className="block h-10 w-full">
      <svg viewBox="0 0 64 40" className="block size-full" aria-hidden="true">
        <rect x="17" y="3" width="30" height="34" rx="4" fill="none" stroke="currentColor" strokeOpacity="0.32" />
        <rect x="26" y="8" width="12" height="12" rx="2" fill="currentColor" fillOpacity="0.38" />
        <rect x="23" y="23" width="18" height="3.5" rx="1.5" fill="currentColor" fillOpacity="0.5" />
        <rect x="21" y="29" width="22" height="4" rx="1.5" fill="currentColor" fillOpacity="0.12" />
      </svg>
    </span>
  );
}
