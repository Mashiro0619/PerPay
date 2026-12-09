import { encode, renderSVG } from "uqr";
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

function isFinderModule(row: number, col: number, border: number, size: number): boolean {
  const innerSize = size - border * 2;
  const r = row - border;
  const c = col - border;
  if (r < 0 || c < 0 || r >= innerSize || c >= innerSize) return false;
  const inTopLeft = r < 7 && c < 7;
  const inTopRight = r < 7 && c >= innerSize - 7;
  const inBottomLeft = r >= innerSize - 7 && c < 7;
  return inTopLeft || inTopRight || inBottomLeft;
}

function renderFinderEye(
  x: number,
  y: number,
  pixelSize: number,
  rounded: boolean,
  fg: string,
  bg: string,
): string {
  const outer = 7 * pixelSize;
  const middle = 5 * pixelSize;
  const inner = 3 * pixelSize;
  const rxOuter = rounded ? Math.round(pixelSize * 1.45 * 10) / 10 : 0;
  const rxMiddle = rounded ? Math.round(pixelSize * 0.9 * 10) / 10 : 0;
  const rxInner = rounded ? Math.round(pixelSize * 0.75 * 10) / 10 : 0;
  return (
    `<rect x="${x}" y="${y}" width="${outer}" height="${outer}" rx="${rxOuter}" fill="${fg}"/>` +
    `<rect x="${x + pixelSize}" y="${y + pixelSize}" width="${middle}" height="${middle}" rx="${rxMiddle}" fill="${bg}"/>` +
    `<rect x="${x + 2 * pixelSize}" y="${y + 2 * pixelSize}" width="${inner}" height="${inner}" rx="${rxInner}" fill="${fg}"/>`
  );
}

function renderAlipayCenterBadge(cx: number, cy: number, badgeSize: number): string {
  const half = badgeSize / 2;
  const x = Math.round((cx - half) * 10) / 10;
  const y = Math.round((cy - half) * 10) / 10;
  const rx = Math.round(badgeSize * 0.24 * 10) / 10;
  const iconScale = (badgeSize * 0.62) / 24;
  const tx = Math.round((cx - 12 * iconScale) * 10) / 10;
  const ty = Math.round((cy - 12 * iconScale) * 10) / 10;
  const scaleStr = (Math.round(iconScale * 1000) / 1000).toString();
  return (
    `<rect x="${x}" y="${y}" width="${badgeSize}" height="${badgeSize}" rx="${rx}" fill="#1677ff"/>` +
    `<g transform="translate(${tx} ${ty}) scale(${scaleStr})" fill="none" stroke="#ffffff" stroke-width="2.3" stroke-linecap="round" stroke-linejoin="round">` +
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

  if (dotStyle === "square" && centerBadge === "none") {
    return renderSVG(payload, {
      ecc: "M",
      boostEcc: true,
      border: 4,
      pixelSize: 8,
      blackColor: fg,
      whiteColor: "#ffffff",
    });
  }

  const border = 4;
  const pixelSize = 8;
  const bg = "#ffffff";
  const hasBadge = centerBadge !== "none";
  const qr = encode(payload, {
    ecc: hasBadge ? "H" : "M",
    boostEcc: true,
    border,
  });
  const size = qr.size;
  const innerSize = size - border * 2;
  const svgSize = size * pixelSize;

  let cutoutMin = -1;
  let cutoutMax = -1;
  let cutoutPx = 0;
  if (hasBadge) {
    let cutoutModules = Math.min(9, Math.max(5, Math.floor(innerSize * 0.2)));
    if (cutoutModules % 2 !== innerSize % 2) {
      cutoutModules = Math.max(5, cutoutModules - 1);
    }
    cutoutMin = Math.floor((size - cutoutModules) / 2);
    cutoutMax = cutoutMin + cutoutModules - 1;
    cutoutPx = cutoutModules * pixelSize;
  }

  const parts: string[] = [
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${svgSize} ${svgSize}" width="${svgSize}" height="${svgSize}" shape-rendering="geometricPrecision">`,
    `<rect width="${svgSize}" height="${svgSize}" fill="${bg}"/>`,
  ];

  const rounded = dotStyle === "rounded";
  parts.push(
    renderFinderEye(border * pixelSize, border * pixelSize, pixelSize, rounded, fg, bg),
    renderFinderEye((size - border - 7) * pixelSize, border * pixelSize, pixelSize, rounded, fg, bg),
    renderFinderEye(border * pixelSize, (size - border - 7) * pixelSize, pixelSize, rounded, fg, bg),
  );

  const dotSize = rounded ? pixelSize * 0.84 : pixelSize;
  const dotInset = (pixelSize - dotSize) / 2;
  const dotRadius = rounded ? dotSize * 0.42 : 0;
  const moduleElements: string[] = [];

  for (let row = border; row < size - border; row += 1) {
    const line = qr.data[row];
    if (!line) continue;
    for (let col = border; col < size - border; col += 1) {
      if (!line[col]) continue;
      if (isFinderModule(row, col, border, size)) continue;
      if (
        hasBadge &&
        row >= cutoutMin &&
        row <= cutoutMax &&
        col >= cutoutMin &&
        col <= cutoutMax
      ) {
        continue;
      }
      const x = col * pixelSize + dotInset;
      const y = row * pixelSize + dotInset;
      if (rounded) {
        moduleElements.push(
          `<rect x="${Math.round(x * 10) / 10}" y="${Math.round(y * 10) / 10}" width="${Math.round(dotSize * 10) / 10}" height="${Math.round(dotSize * 10) / 10}" rx="${Math.round(dotRadius * 10) / 10}"/>`,
        );
      } else {
        moduleElements.push(
          `<rect x="${x}" y="${y}" width="${pixelSize}" height="${pixelSize}"/>`,
        );
      }
    }
  }

  if (moduleElements.length > 0) {
    parts.push(`<g fill="${fg}">${moduleElements.join("")}</g>`);
  }

  if (hasBadge) {
    const boxStart = cutoutMin * pixelSize;
    const pad = Math.max(2, Math.round(pixelSize * 0.35));
    const frameX = boxStart - pad;
    const frameSize = cutoutPx + pad * 2;
    const frameRx = Math.round(frameSize * 0.22 * 10) / 10;
    parts.push(
      `<rect x="${frameX}" y="${frameX}" width="${frameSize}" height="${frameSize}" rx="${frameRx}" fill="${bg}" stroke="rgba(17,17,20,0.08)" stroke-width="1"/>`,
    );
    if (centerBadge === "alipay") {
      const cx = boxStart + cutoutPx / 2;
      const badgeSize = Math.round(cutoutPx * 0.88);
      parts.push(renderAlipayCenterBadge(cx, cx, badgeSize));
    }
  }

  parts.push("</svg>");
  return parts.join("");
}
