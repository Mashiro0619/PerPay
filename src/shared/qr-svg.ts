import { encode, QrCodeDataType, renderSVG } from "uqr";
import {
  DEFAULT_CHECKOUT_QR_CENTER_BADGE,
  DEFAULT_CHECKOUT_QR_DOT_STYLE,
  type CheckoutQrCenterBadge,
  type CheckoutQrDotStyle,
} from "./checkout-display.ts";
import { calibrateQrForegroundColor } from "./checkout-theme-color.ts";

export interface QrSvgRenderOptions {
  readonly dotStyle?: CheckoutQrDotStyle;
  readonly centerBadge?: CheckoutQrCenterBadge;
  readonly fgColor?: string | null;
}

const border = 4;
const pixelSize = 8;
const bg = "#ffffff";

function renderFinderEye(
  x: number,
  y: number,
  rounded: boolean,
  fg: string,
): string {
  function layer(inset: number, radius: number, fill: string): string {
    const offset = inset * pixelSize;
    const size = (7 - inset * 2) * pixelSize;
    return `<rect x="${x + offset}" y="${y + offset}" width="${size}" height="${size}" rx="${rounded ? radius : 0}" fill="${fill}"/>`;
  }
  return layer(0, 11.6, fg) + layer(1, 7.2, bg) + layer(2, 6, fg);
}

function renderAlipayCenterBadge(center: number, badgeSize: number): string {
  const position = Math.round((center - badgeSize / 2) * 10) / 10;
  const rx = Math.round(badgeSize * 0.24 * 10) / 10;
  const iconScale = (badgeSize * 0.62) / 24;
  const translate = Math.round((center - 12 * iconScale) * 10) / 10;
  const scaleStr = (Math.round(iconScale * 1000) / 1000).toString();
  return (
    `<rect x="${position}" y="${position}" width="${badgeSize}" height="${badgeSize}" rx="${rx}" fill="#1677ff"/>` +
    `<g transform="translate(${translate} ${translate}) scale(${scaleStr})" fill="none" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">` +
    `<path d="M12 3.5v4.2"/>` +
    `<path d="M5 7.8h14"/>` +
    `<path d="M6.5 11.8h11c-1.2 4.1-4.8 7-10.5 8.2"/>` +
    `<path d="M9.2 12.2c1.8 3.6 5.2 6.2 9.8 7.8"/>` +
    `</g>`
  );
}

/**
 * Pure isometric QR SVG renderer shared by the HTTP server (/qr.svg) and the
 * authenticated Checkout Studio 1:1 preview iframe.
 */
export function renderQrCodeSvg(
  payload: string,
  options?: QrSvgRenderOptions,
): string {
  const dotStyle = options?.dotStyle ?? DEFAULT_CHECKOUT_QR_DOT_STYLE;
  const centerBadge = options?.centerBadge ?? DEFAULT_CHECKOUT_QR_CENTER_BADGE;
  const fg = options?.fgColor ? calibrateQrForegroundColor(options.fgColor) : "#2f2f2c";

  const hasBadge = centerBadge !== "none";
  if (dotStyle === "square" && !hasBadge) {
    return renderSVG(payload, {
      ecc: "M",
      boostEcc: true,
      border,
      pixelSize,
      blackColor: fg,
      whiteColor: bg,
    });
  }
  const { size, data, types } = encode(payload, {
    ecc: hasBadge ? "H" : "M",
    boostEcc: true,
    border,
  });
  const innerSize = size - border * 2;
  const svgSize = size * pixelSize;

  // Keep an odd number of modules centered under the badge.
  const limit = Math.min(9, Math.max(5, Math.floor(innerSize * 0.2)));
  const cutout = hasBadge ? limit - (limit % 2 === 0 ? 1 : 0) : 0;
  const start = Math.floor((size - cutout) / 2);
  const end = start + cutout;
  const near = border * pixelSize;
  const far = (size - border - 7) * pixelSize;
  const rounded = dotStyle === "rounded";

  const parts = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgSize} ${svgSize}" width="${svgSize}" height="${svgSize}" shape-rendering="geometricPrecision">`,
    `<rect width="${svgSize}" height="${svgSize}" fill="${bg}"/>`,
    renderFinderEye(near, near, rounded, fg),
    renderFinderEye(far, near, rounded, fg),
    renderFinderEye(near, far, rounded, fg),
    `<g fill="${fg}">`,
  ];

  // Decorative gaps break alignment and timing patterns at some raster sizes.
  // Leave the original corner radius and keep data dots centered within each cell.
  const dotInset = 0.3;
  const dotSize = pixelSize - 2 * dotInset;
  const dotAt = Array.from({ length: size }, (_, index) => String(index * pixelSize + dotInset));
  for (let row = border; row < size - border; row += 1) {
    const line = data[row]!;
    const inBadge = row >= start && row < end;
    for (let col = border; col < size - border; col += 1) {
      if (!line[col] || (inBadge && col >= start && col < end)) continue;
      const type = types[row]![col];
      if (type === QrCodeDataType.Position) continue;
      if (rounded && type === QrCodeDataType.Data) {
        parts.push(`<rect x="${dotAt[col]}" y="${dotAt[row]}" width="${dotSize}" height="${dotSize}" rx="2.8"/>`);
      } else {
        parts.push(`<rect x="${col * pixelSize}" y="${row * pixelSize}" width="${pixelSize}" height="${pixelSize}"/>`);
      }
    }
  }
  parts.push("</g>");

  if (hasBadge) {
    const cutoutPx = cutout * pixelSize;
    const boxStart = start * pixelSize;
    const pad = Math.max(2, Math.round(pixelSize * 0.35));
    const frameX = boxStart - pad;
    const frameSize = cutoutPx + pad * 2;
    const frameRx = Math.round(frameSize * 0.22 * 10) / 10;
    parts.push(
      `<rect x="${frameX}" y="${frameX}" width="${frameSize}" height="${frameSize}" rx="${frameRx}" fill="${bg}" stroke="rgba(17,17,20,0.08)" stroke-width="1"/>`,
    );
    if (centerBadge === "alipay") {
      parts.push(renderAlipayCenterBadge(svgSize / 2, Math.round(cutoutPx * 0.88)));
    }
  }

  parts.push("</svg>");
  return parts.join("");
}
