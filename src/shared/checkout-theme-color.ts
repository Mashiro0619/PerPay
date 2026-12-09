import { sanitizeCheckoutCustomCss } from "./checkout-custom-css.ts";

export const CHECKOUT_HEX_COLOR_PATTERN = /^#[0-9a-f]{6}$/i;

export function isCheckoutHexColor(value: unknown): value is string {
  return typeof value === "string" && CHECKOUT_HEX_COLOR_PATTERN.test(value);
}

export function normalizeCheckoutHexColor(
  value: unknown,
): string | null | undefined {
  if (value === null) return null;
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (!CHECKOUT_HEX_COLOR_PATTERN.test(trimmed)) return undefined;
  return trimmed.toLowerCase();
}

export interface RgbColor {
  readonly r: number;
  readonly g: number;
  readonly b: number;
}

export interface HslColor {
  readonly h: number;
  readonly s: number;
  readonly l: number;
}

export function hexToRgb(hex: string): RgbColor {
  const clean = hex.slice(1);
  return {
    r: Number.parseInt(clean.slice(0, 2), 16),
    g: Number.parseInt(clean.slice(2, 4), 16),
    b: Number.parseInt(clean.slice(4, 6), 16),
  };
}

function clampByte(value: number): number {
  return Math.max(0, Math.min(255, Math.round(value)));
}

export function rgbToHex({ r, g, b }: RgbColor): string {
  return (
    "#" +
    clampByte(r).toString(16).padStart(2, "0") +
    clampByte(g).toString(16).padStart(2, "0") +
    clampByte(b).toString(16).padStart(2, "0")
  );
}

export function rgbToHsl({ r, g, b }: RgbColor): HslColor {
  const rn = r / 255;
  const gn = g / 255;
  const bn = b / 255;
  const max = Math.max(rn, gn, bn);
  const min = Math.min(rn, gn, bn);
  const delta = max - min;
  const l = (max + min) / 2;

  if (delta === 0) {
    return { h: 0, s: 0, l };
  }

  const s = l > 0.5 ? delta / (2 - max - min) : delta / (max + min);
  let h = 0;
  if (max === rn) {
    h = (gn - bn) / delta + (gn < bn ? 6 : 0);
  } else if (max === gn) {
    h = (bn - rn) / delta + 2;
  } else {
    h = (rn - gn) / delta + 4;
  }
  return { h: (h * 60) % 360, s, l };
}

export function hslToRgb({ h, s, l }: HslColor): RgbColor {
  const hn = ((h % 360) + 360) % 360;
  const sn = Math.max(0, Math.min(1, s));
  const ln = Math.max(0, Math.min(1, l));
  if (sn === 0) {
    const gray = Math.round(ln * 255);
    return { r: gray, g: gray, b: gray };
  }
  const c = (1 - Math.abs(2 * ln - 1)) * sn;
  const x = c * (1 - Math.abs(((hn / 60) % 2) - 1));
  const m = ln - c / 2;
  let rp = 0;
  let gp = 0;
  let bp = 0;
  if (hn < 60) {
    rp = c;
    gp = x;
  } else if (hn < 120) {
    rp = x;
    gp = c;
  } else if (hn < 180) {
    gp = c;
    bp = x;
  } else if (hn < 240) {
    gp = x;
    bp = c;
  } else if (hn < 300) {
    rp = x;
    bp = c;
  } else {
    rp = c;
    bp = x;
  }
  return {
    r: clampByte((rp + m) * 255),
    g: clampByte((gp + m) * 255),
    b: clampByte((bp + m) * 255),
  };
}

function srgbChannelToLinear(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

export function relativeLuminance(hex: string): number {
  const { r, g, b } = hexToRgb(hex);
  return (
    0.2126 * srgbChannelToLinear(r) +
    0.7152 * srgbChannelToLinear(g) +
    0.0722 * srgbChannelToLinear(b)
  );
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lumA = relativeLuminance(hexA);
  const lumB = relativeLuminance(hexB);
  const lighter = Math.max(lumA, lumB);
  const darker = Math.min(lumA, lumB);
  return (lighter + 0.05) / (darker + 0.05);
}

export function pickReadableForeground(backgroundHex: string): "#ffffff" | "#111111" {
  const whiteContrast = contrastRatio(backgroundHex, "#ffffff");
  const darkContrast = contrastRatio(backgroundHex, "#111111");
  return whiteContrast >= darkContrast ? "#ffffff" : "#111111";
}

function adjustLightnessForContrast(
  baseHex: string,
  targetBgHex: string,
  minRatio: number,
  direction: "darken" | "lighten",
): string {
  if (contrastRatio(baseHex, targetBgHex) >= minRatio) {
    return baseHex;
  }
  const hsl = rgbToHsl(hexToRgb(baseHex));
  let bestHex = baseHex;
  let bestRatio = contrastRatio(baseHex, targetBgHex);
  for (let step = 1; step <= 50; step += 1) {
    const delta = step * 0.02;
    const nextL =
      direction === "darken"
        ? Math.max(0.04, hsl.l - delta)
        : Math.min(0.95, hsl.l + delta);
    const candidate = rgbToHex(hslToRgb({ h: hsl.h, s: hsl.s, l: nextL }));
    const ratio = contrastRatio(candidate, targetBgHex);
    if (ratio > bestRatio) {
      bestRatio = ratio;
      bestHex = candidate;
    }
    if (ratio >= minRatio) {
      return candidate;
    }
  }
  return bestHex;
}

function calibrateForForeground(
  colorHex: string,
  foregroundHex: "#ffffff" | "#111111",
  minRatio = 4.5,
): string {
  if (contrastRatio(colorHex, foregroundHex) >= minRatio) return colorHex;
  const direction = foregroundHex === "#ffffff" ? "darken" : "lighten";
  const adjusted = adjustLightnessForContrast(colorHex, foregroundHex, minRatio, direction);
  return adjusted;
}

function rgbaFromHex(hex: string, alpha: number): string {
  const { r, g, b } = hexToRgb(hex);
  const safeAlpha = Math.max(0, Math.min(1, Math.round(alpha * 1000) / 1000));
  return `rgba(${r}, ${g}, ${b}, ${safeAlpha})`;
}

function deriveGradientEnd(
  hex: string,
  mode: "light" | "dark",
  foregroundHex: "#ffffff" | "#111111",
): string {
  const hsl = rgbToHsl(hexToRgb(hex));
  // Keep analogous shift subtle (+12 deg max, or -14 deg toward cyan for blues 205..235)
  // so Alipay blue (#1677ff) becomes a rich oceanic royal blue instead of jarring purple.
  const hueShift = hsl.h >= 200 && hsl.h <= 232 ? -14 : 14;
  const shiftedHue = (hsl.h + hueShift + 360) % 360;
  const shiftedLightness =
    foregroundHex === "#111111"
      ? Math.min(0.88, Math.max(0.58, hsl.l + 0.06))
      : mode === "light"
        ? Math.max(0.18, Math.min(0.68, hsl.l - 0.1))
        : Math.max(0.32, Math.min(0.8, hsl.l + 0.08));
  const shiftedSat = hsl.s < 0.08 ? hsl.s : Math.min(0.92, Math.max(0.35, hsl.s + 0.06));
  const raw = rgbToHex(hslToRgb({ h: shiftedHue, s: shiftedSat, l: shiftedLightness }));
  return calibrateForForeground(raw, foregroundHex, 4.5);
}

/**
 * Calibrates any custom QR foreground color so its contrast ratio against pure white (#ffffff)
 * is at least 8.0:1, guaranteeing reliable scan readability across all Alipay & camera scanners.
 */
export function calibrateQrForegroundColor(rawHex: string): string {
  const normalized = normalizeCheckoutHexColor(rawHex);
  if (!normalized) return "#2f2f2c";
  if (contrastRatio(normalized, "#ffffff") >= 8.0) return normalized;
  const darkened = adjustLightnessForContrast(normalized, "#ffffff", 8.0, "darken");
  return contrastRatio(darkened, "#ffffff") >= 8.0 ? darkened : "#2f2f2c";
}

export interface DerivedBrandPaletteMode {
  readonly primary: string;
  readonly primaryForeground: "#ffffff" | "#111111";
  readonly primaryContrast: number;
  readonly accentText: string;
  readonly accentSoft: string;
  readonly accentTint: string;
  readonly accentBorder: string;
  readonly gradientEnd: string;
}

export interface DerivedBrandPalette {
  readonly source: string;
  readonly light: DerivedBrandPaletteMode;
  readonly dark: DerivedBrandPaletteMode;
}

/**
 * Derive WCAG-AA calibrated light and dark palettes from any arbitrary #rrggbb brand color.
 */
export function deriveBrandColorPalette(rawHex: string): DerivedBrandPalette {
  const source = normalizeCheckoutHexColor(rawHex);
  if (!source) {
    throw new RangeError("brand color must be a valid #rrggbb hex string");
  }

  // Light mode button primary: prefer crisp white text for saturated mid-tone brand colors
  // (e.g. Alipay #1677ff at ~4.1:1 vs white) by nudging lightness slightly darker to hit >= 4.5:1,
  // while keeping truly bright/pastel colors (yellow/lime/cream) on dark #111111 text.
  let lightPrimary = source;
  let lightFg: "#ffffff" | "#111111";
  const whiteContrast = contrastRatio(source, "#ffffff");
  if (whiteContrast >= 4.5) {
    lightFg = "#ffffff";
  } else if (whiteContrast >= 3.2) {
    lightPrimary = adjustLightnessForContrast(source, "#ffffff", 4.5, "darken");
    lightFg = contrastRatio(lightPrimary, "#ffffff") >= 4.5 ? "#ffffff" : pickReadableForeground(lightPrimary);
  } else {
    lightFg = pickReadableForeground(lightPrimary);
    if (contrastRatio(lightPrimary, lightFg) < 4.5) {
      lightPrimary =
        lightFg === "#ffffff"
          ? adjustLightnessForContrast(source, "#ffffff", 4.5, "darken")
          : adjustLightnessForContrast(source, "#111111", 4.5, "lighten");
      lightFg = pickReadableForeground(lightPrimary);
    }
  }
  const lightAccentText = adjustLightnessForContrast(source, "#ffffff", 4.5, "darken");

  // Dark mode button primary: lift very dark shades so they stand out cleanly on #121214 cards,
  // and prefer crisp white foreground for saturated mid-tone brand colors (e.g. Alipay #1677ff)
  // whenever white achieves >= 4.5:1 while keeping >= 2.8:1 contrast against the dark card.
  let darkPrimary = source;
  if (contrastRatio(darkPrimary, "#121214") < 2.8) {
    darkPrimary = adjustLightnessForContrast(source, "#121214", 3.4, "lighten");
  }
  let darkFg: "#ffffff" | "#111111";
  const darkWhiteContrast = contrastRatio(darkPrimary, "#ffffff");
  if (darkWhiteContrast >= 4.5) {
    darkFg = "#ffffff";
  } else if (darkWhiteContrast >= 3.2) {
    const candidate = adjustLightnessForContrast(darkPrimary, "#ffffff", 4.5, "darken");
    if (
      contrastRatio(candidate, "#ffffff") >= 4.5 &&
      contrastRatio(candidate, "#121214") >= 2.8
    ) {
      darkPrimary = candidate;
      darkFg = "#ffffff";
    } else {
      darkFg = pickReadableForeground(darkPrimary);
    }
  } else {
    darkFg = pickReadableForeground(darkPrimary);
  }
  if (contrastRatio(darkPrimary, darkFg) < 4.5) {
    darkPrimary =
      darkFg === "#ffffff"
        ? adjustLightnessForContrast(darkPrimary, "#ffffff", 4.5, "darken")
        : adjustLightnessForContrast(darkPrimary, "#111111", 4.5, "lighten");
    darkFg = pickReadableForeground(darkPrimary);
  }
  // Target >= 6.0:1 in dark mode so accented amounts & badges look luminous on dark cards.
  const darkAccentText = adjustLightnessForContrast(source, "#121214", 6.0, "lighten");

  return {
    source,
    light: {
      primary: lightPrimary,
      primaryForeground: lightFg,
      primaryContrast: Math.round(contrastRatio(lightPrimary, lightFg) * 10) / 10,
      accentText: lightAccentText,
      accentSoft: rgbaFromHex(lightPrimary, 0.1),
      accentTint: rgbaFromHex(lightPrimary, 0.07),
      accentBorder: rgbaFromHex(lightPrimary, 0.28),
      gradientEnd: deriveGradientEnd(lightPrimary, "light", lightFg),
    },
    dark: {
      primary: darkPrimary,
      primaryForeground: darkFg,
      primaryContrast: Math.round(contrastRatio(darkPrimary, darkFg) * 10) / 10,
      accentText: darkAccentText,
      accentSoft: rgbaFromHex(darkPrimary, 0.18),
      accentTint: rgbaFromHex(darkPrimary, 0.14),
      accentBorder: rgbaFromHex(darkPrimary, 0.38),
      gradientEnd: deriveGradientEnd(darkPrimary, "dark", darkFg),
    },
  };
}

export interface CheckoutCustomThemeStyleInput {
  readonly brandColor?: string | null;
  readonly brandSecondaryColor?: string | null;
  readonly bgColorLight?: string | null;
  readonly bgColorDark?: string | null;
  readonly bgBlur?: number | null;
  readonly bgOverlay?: number | null;
  readonly customCss?: string | null;
}

function clampInt(value: number | null | undefined, min: number, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return Math.max(min, Math.min(max, Math.round(value)));
}

function buildCanvasVars(canvasHex: string, mode: "light" | "dark"): readonly string[] {
  const isLightCanvas = relativeLuminance(canvasHex) >= 0.35;
  const hsl = rgbToHsl(hexToRgb(canvasHex));
  const splitPanelHex = isLightCanvas
    ? rgbToHex(hslToRgb({ h: hsl.h, s: Math.min(hsl.s, 0.45), l: Math.max(0.86, hsl.l - 0.04) }))
    : rgbToHex(hslToRgb({ h: hsl.h, s: Math.min(hsl.s, 0.45), l: Math.min(0.24, hsl.l + 0.05) }));
  const cardHex = isLightCanvas
    ? "#ffffff"
    : rgbToHex(hslToRgb({ h: hsl.h, s: Math.min(hsl.s, 0.35), l: Math.min(0.18, Math.max(0.09, hsl.l + 0.03)) }));
  const fgHex = isLightCanvas ? "#111114" : "#f4f4f6";
  const mutedHex = isLightCanvas ? "#52525b" : "#a1a1aa";
  const borderHex = isLightCanvas ? "rgba(17, 17, 20, 0.12)" : "rgba(255, 255, 255, 0.14)";
  const lines = [
    `--background: ${canvasHex};`,
    `--checkout-canvas-bg: ${canvasHex};`,
    `--checkout-split-bg: ${splitPanelHex};`,
    `--card: ${cardHex};`,
    `--checkout-surface-fg: ${fgHex};`,
    `--checkout-surface-muted: ${mutedHex};`,
    `--border: ${borderHex};`,
  ];
  if (mode === "light" && !isLightCanvas) {
    lines.push(`--foreground: ${fgHex};`, `--muted-foreground: ${mutedHex};`, `--card-foreground: ${fgHex};`);
  } else if (mode === "dark" && isLightCanvas) {
    lines.push(`--foreground: ${fgHex};`, `--muted-foreground: ${mutedHex};`, `--card-foreground: ${fgHex};`);
  }
  return lines;
}

/**
 * Generates strictly validated CSS variable declarations safe for injection inside
 * a CSP-nonce `<style>` element (never inline style attributes).
 */
export function buildCheckoutCustomThemeCss(
  input: CheckoutCustomThemeStyleInput,
): string {
  const brandHex = normalizeCheckoutHexColor(input.brandColor ?? null);
  const secondaryHex = normalizeCheckoutHexColor(input.brandSecondaryColor ?? null);
  const bgLightHex = normalizeCheckoutHexColor(input.bgColorLight ?? null);
  const bgDarkHex = normalizeCheckoutHexColor(input.bgColorDark ?? null);
  const blur = clampInt(input.bgBlur, 0, 24);
  const overlay = clampInt(input.bgOverlay, 0, 80);

  const sharedDecls: string[] = [];
  const lightDecls: string[] = [];
  const darkDecls: string[] = [];

  if (brandHex) {
    const palette = deriveBrandColorPalette(brandHex);
    const secondaryLight = secondaryHex
      ? calibrateForForeground(secondaryHex, palette.light.primaryForeground, 4.5)
      : palette.light.gradientEnd;
    const secondaryDark = secondaryHex
      ? calibrateForForeground(secondaryHex, palette.dark.primaryForeground, 4.5)
      : palette.dark.gradientEnd;
    lightDecls.push(
      `--primary: ${palette.light.primary};`,
      `--primary-foreground: ${palette.light.primaryForeground};`,
      `--ring: ${palette.light.primary};`,
      `--checkout-accent: ${palette.light.primary};`,
      `--checkout-accent-fg: ${palette.light.primaryForeground};`,
      `--checkout-accent-text: ${palette.light.accentText};`,
      `--checkout-accent-soft: ${palette.light.accentSoft};`,
      `--checkout-accent-tint: ${palette.light.accentTint};`,
      `--checkout-accent-border: ${palette.light.accentBorder};`,
      `--checkout-gradient-end: ${secondaryLight};`,
    );
    darkDecls.push(
      `--primary: ${palette.dark.primary};`,
      `--primary-foreground: ${palette.dark.primaryForeground};`,
      `--ring: ${palette.dark.primary};`,
      `--checkout-accent: ${palette.dark.primary};`,
      `--checkout-accent-fg: ${palette.dark.primaryForeground};`,
      `--checkout-accent-text: ${palette.dark.accentText};`,
      `--checkout-accent-soft: ${palette.dark.accentSoft};`,
      `--checkout-accent-tint: ${palette.dark.accentTint};`,
      `--checkout-accent-border: ${palette.dark.accentBorder};`,
      `--checkout-gradient-end: ${secondaryDark};`,
    );
  } else if (secondaryHex) {
    const secondaryPalette = deriveBrandColorPalette(secondaryHex);
    lightDecls.push(`--checkout-gradient-end: ${secondaryPalette.light.primary};`);
    darkDecls.push(`--checkout-gradient-end: ${secondaryPalette.dark.primary};`);
  }

  if (bgLightHex) {
    lightDecls.push(...buildCanvasVars(bgLightHex, "light"));
  }
  if (bgDarkHex) {
    darkDecls.push(...buildCanvasVars(bgDarkHex, "dark"));
  }

  if (blur !== null && blur > 0) {
    sharedDecls.push(`--checkout-bg-blur: ${blur}px;`);
  }
  if (overlay !== null) {
    const alpha = Math.round((overlay / 100) * 1000) / 1000;
    sharedDecls.push(`--checkout-bg-overlay-alpha: ${alpha};`);
  }

  const rules: string[] = [];
  if (sharedDecls.length > 0) {
    rules.push(`.checkout-page, :root { ${sharedDecls.join(" ")} }`);
  }
  if (lightDecls.length > 0) {
    rules.push(`:root:not(.dark) .checkout-page, :root:not(.dark) { ${lightDecls.join(" ")} }`);
  }
  if (darkDecls.length > 0) {
    rules.push(`:root.dark .checkout-page, :root.dark { ${darkDecls.join(" ")} }`);
    rules.push(
      `@media (prefers-color-scheme: dark) { :root:not([data-theme]) .checkout-page, :root:not([data-theme]) { ${darkDecls.join(" ")} } }`,
    );
  } else if (bgLightHex) {
    // When only bgColorLight is customized, prevent light --card/#fff from overriding system dark mode before JS runs.
    rules.push(
      `@media (prefers-color-scheme: dark) { :root:not([data-theme]) .checkout-page, :root:not([data-theme]) { --background: var(--background-dark); --checkout-canvas-bg: var(--background-dark); --checkout-split-bg: oklch(0.175 0 0); --card: var(--card-dark); --foreground: var(--foreground-dark); --card-foreground: var(--card-foreground-dark); --muted-foreground: var(--muted-foreground-dark); --border: var(--border-dark); } }`,
    );
  }
  if (input.customCss) {
    const sanitized = sanitizeCheckoutCustomCss(input.customCss);
    if (sanitized.ok && sanitized.css) {
      rules.push(sanitized.css);
      // Non-overridable payment-integrity lock (user CSS cannot emit !important).
      rules.push(
        `[data-checkout-page] [data-qr-image], [data-checkout-page] [data-qr-trigger] { opacity: 1 !important; visibility: visible !important; filter: none !important; transform: none !important; }`,
        `[data-checkout-page] [data-payable-amount] { opacity: 1 !important; visibility: visible !important; filter: none !important; }`,
      );
    }
  }
  return rules.join("\n");
}
