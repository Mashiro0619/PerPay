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
  const high = clampByte((c + m) * 255);
  const middle = clampByte((x + m) * 255);
  const low = clampByte(m * 255);
  if (hn < 60) return { r: high, g: middle, b: low };
  if (hn < 120) return { r: middle, g: high, b: low };
  if (hn < 180) return { r: low, g: high, b: middle };
  if (hn < 240) return { r: low, g: middle, b: high };
  if (hn < 300) return { r: middle, g: low, b: high };
  return { r: high, g: low, b: middle };
}

// All calibrated colors use byte channels. Keep the same sRGB curve for every
// candidate without converting intermediate RGB triples to hex and back.
function srgbChannelToLinear(channel: number): number {
  const s = channel / 255;
  return s <= 0.04045 ? s / 12.92 : Math.pow((s + 0.055) / 1.055, 2.4);
}

const LINEAR = Array.from({ length: 256 }, (_, channel) => srgbChannelToLinear(channel));

function linearChannel(value: number): number {
  return LINEAR[value] ?? srgbChannelToLinear(value);
}

function luminance({ r, g, b }: RgbColor): number {
  return 0.2126 * linearChannel(r) + 0.7152 * linearChannel(g) + 0.0722 * linearChannel(b);
}

export function relativeLuminance(hex: string): number {
  return luminance(hexToRgb(hex));
}

function contrast(a: number, b: number): number {
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

export function contrastRatio(hexA: string, hexB: string): number {
  return contrast(relativeLuminance(hexA), relativeLuminance(hexB));
}

type Foreground = "#ffffff" | "#111111";
const surfaceLuminance = {
  "#ffffff": relativeLuminance("#ffffff"),
  "#111111": relativeLuminance("#111111"),
  "#121214": relativeLuminance("#121214"),
};

function onSurface(color: RgbColor, surface: keyof typeof surfaceLuminance): number {
  return contrast(luminance(color), surfaceLuminance[surface]);
}

function readableForeground(bg: number): Foreground {
  return contrast(bg, surfaceLuminance["#ffffff"]) >= contrast(bg, surfaceLuminance["#111111"])
    ? "#ffffff"
    : "#111111";
}

export function pickReadableForeground(backgroundHex: string): Foreground {
  return readableForeground(relativeLuminance(backgroundHex));
}

function calibrated(base: RgbColor, target: keyof typeof surfaceLuminance, minRatio = 4.5): RgbColor {
  if (onSurface(base, target) >= minRatio) return base;
  const { h, s, l } = rgbToHsl(base);
  // At fixed hue and saturation each channel moves with lightness. Find the
  // first passing 2% step, keeping the exact grid used by saved themes.
  function sample(step: number) {
    const delta = step * 0.02;
    const next = target === "#ffffff" ? Math.max(0.04, l - delta) : Math.min(0.95, l + delta);
    return hslToRgb({ h, s, l: next });
  }
  let low = 1;
  let high = 50;
  while (low < high) {
    const mid = Math.floor((low + high) / 2);
    if (onSurface(sample(mid), target) >= minRatio) high = mid;
    else low = mid + 1;
  }
  return sample(low);
}

function deriveGradientEnd(
  primary: RgbColor,
  mode: "light" | "dark",
  foregroundHex: Foreground,
): string {
  const hsl = rgbToHsl(primary);
  // Shift blue toward cyan to keep the gradient close to the Alipay brand hue.
  const hueShift = hsl.h >= 200 && hsl.h <= 232 ? -14 : 14;
  const shiftedHue = (hsl.h + hueShift + 360) % 360;
  const shiftedLightness =
    foregroundHex === "#111111"
      ? Math.min(0.88, Math.max(0.58, hsl.l + 0.06))
      : mode === "light"
        ? Math.max(0.18, Math.min(0.68, hsl.l - 0.1))
        : Math.max(0.32, Math.min(0.8, hsl.l + 0.08));
  const shiftedSat = hsl.s < 0.08 ? hsl.s : Math.min(0.92, Math.max(0.35, hsl.s + 0.06));
  const raw = hslToRgb({ h: shiftedHue, s: shiftedSat, l: shiftedLightness });
  return rgbToHex(calibrated(raw, foregroundHex));
}

/** Calibrate QR foregrounds for a contrast ratio of at least 8:1 on white. */
export function calibrateQrForegroundColor(rawHex: string): string {
  const normalized = normalizeCheckoutHexColor(rawHex);
  if (!normalized) return "#2f2f2c";
  const darkened = calibrated(hexToRgb(normalized), "#ffffff", 8);
  return onSurface(darkened, "#ffffff") >= 8 ? rgbToHex(darkened) : "#2f2f2c";
}

export type DerivedBrandPaletteMode = ReturnType<typeof derivePaletteMode>;
export type DerivedBrandPalette = ReturnType<typeof deriveBrandColorPalette>;

/**
 * Derive WCAG-AA calibrated light and dark palettes from any arbitrary #rrggbb brand color.
 */
export function deriveBrandColorPalette(rawHex: string) {
  const source = normalizeCheckoutHexColor(rawHex);
  if (!source) {
    throw new RangeError("brand color must be a valid #rrggbb hex string");
  }

  const rgb = hexToRgb(source);
  return { source, light: derivePaletteMode(rgb, "light"), dark: derivePaletteMode(rgb, "dark") } as const;
}

function buttonColor(source: RgbColor, dark: boolean) {
  // Lift dark shades off the card. Prefer white text on mid-tones only when
  // darkening the button preserves its contrast against the card.
  let primary = dark && onSurface(source, "#121214") < 2.8
    ? calibrated(source, "#121214", 3.4)
    : source;
  const white = onSurface(primary, "#ffffff");
  if (white >= 3.2 && white < 4.5) {
    const candidate = calibrated(primary, "#ffffff");
    if (!dark || (onSurface(candidate, "#ffffff") >= 4.5 && onSurface(candidate, "#121214") >= 2.8)) {
      primary = candidate;
    }
  }
  const foreground = readableForeground(luminance(primary));
  return { primary: calibrated(primary, foreground), foreground };
}

function derivePaletteMode(source: RgbColor, mode: "light" | "dark", secondary?: RgbColor) {
  const dark = mode === "dark";
  const { primary, foreground } = buttonColor(source, dark);
  const accentText = dark ? calibrated(source, "#121214", 6) : calibrated(source, "#ffffff");
  const { r, g, b } = primary;
  const rgba = (alpha: number) => `rgba(${r}, ${g}, ${b}, ${alpha})`;
  return {
    primary: rgbToHex(primary),
    primaryForeground: foreground,
    primaryContrast: Math.round(onSurface(primary, foreground) * 10) / 10,
    accentText: rgbToHex(accentText),
    accentSoft: rgba(dark ? 0.18 : 0.1),
    accentTint: rgba(dark ? 0.14 : 0.07),
    accentBorder: rgba(dark ? 0.38 : 0.28),
    gradientEnd: secondary ? rgbToHex(calibrated(secondary, foreground)) : deriveGradientEnd(primary, mode, foreground),
  } as const;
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
  const canvas = hexToRgb(canvasHex);
  const isLightCanvas = luminance(canvas) >= 0.35;
  const hsl = rgbToHsl(canvas);
  const splitPanelHex = rgbToHex(hslToRgb({
    h: hsl.h,
    s: Math.min(hsl.s, 0.45),
    l: isLightCanvas ? Math.max(0.86, hsl.l - 0.04) : Math.min(0.24, hsl.l + 0.05),
  }));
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
  if ((mode === "light") !== isLightCanvas) {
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

  const brand = brandHex ? hexToRgb(brandHex) : null;
  const secondary = secondaryHex ? hexToRgb(secondaryHex) : undefined;

  function declarations(mode: "light" | "dark", canvas: string | null | undefined): string {
    if (!brand && !secondary && !canvas) return "";
    const lines: string[] = [];
    if (brand) {
      const colors = derivePaletteMode(brand, mode, secondary);
      lines.push(
        `--primary: ${colors.primary};`,
        `--primary-foreground: ${colors.primaryForeground};`,
        `--ring: ${colors.primary};`,
        `--checkout-accent: ${colors.primary};`,
        `--checkout-accent-fg: ${colors.primaryForeground};`,
        `--checkout-accent-text: ${colors.accentText};`,
        `--checkout-accent-soft: ${colors.accentSoft};`,
        `--checkout-accent-tint: ${colors.accentTint};`,
        `--checkout-accent-border: ${colors.accentBorder};`,
        `--checkout-gradient-end: ${colors.gradientEnd};`,
      );
    } else if (secondary) {
      const { primary } = buttonColor(secondary, mode === "dark");
      lines.push(`--checkout-gradient-end: ${rgbToHex(primary)};`);
    }
    if (canvas) lines.push(...buildCanvasVars(canvas, mode));
    return lines.join(" ");
  }

  const lightDecls = declarations("light", bgLightHex);
  const darkDecls = declarations("dark", bgDarkHex);
  const sharedDecls: string[] = [];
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
  if (lightDecls) {
    rules.push(`:root:not(.dark) .checkout-page, :root:not(.dark) { ${lightDecls} }`);
  }
  if (darkDecls) {
    rules.push(`:root.dark .checkout-page, :root.dark { ${darkDecls} }`);
    rules.push(
      `@media (prefers-color-scheme: dark) { :root:not([data-theme]) .checkout-page, :root:not([data-theme]) { ${darkDecls} } }`,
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
