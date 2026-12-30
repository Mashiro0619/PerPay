import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { runInNewContext } from "node:vm";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";

const source = readFileSync(resolve(process.cwd(), "web/src/styles/theme.css"), "utf8");
const css = (await compile(source)).build([]);
function rawVariables(selector: string) {
  const index = css.indexOf(selector + " {");
  if (index === -1) throw new Error("Selector not found: " + selector);
  const content = css.slice(index + selector.length + 2).split("}")[0]!;
  return Object.fromEntries(
    [...content.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [
      match[1]!,
      match[2]!,
    ]),
  );
}
const rootRaw = rawVariables(":root");
function resolveVariables(raw: Record<string, string>, inherited: Record<string, string> = {}) {
  const merged = { ...inherited, ...raw };
  const resolveToken = (value: string, depth = 0): string => {
    if (depth > 4) return value;
    const ref = /^var\(--([\w-]+)\)$/.exec(value.trim());
    if (ref && ref[1] && ref[1] in merged) return resolveToken(merged[ref[1]]!, depth + 1);
    return value;
  };
  return Object.fromEntries(
    Object.entries(raw).map(([key, value]) => [key, key === "sidebar-ring" ? value : resolveToken(value)]),
  );
}
function variables(selector: string) {
  return resolveVariables(rawVariables(selector), rootRaw);
}
function luminance(color: string) {
  const match = color.match(/oklch\(([\d.]+) ([\d.]+) ([\d.]+)/);
  if (!match) throw new Error("Expected an official OKLCH token: " + color);
  const L = Number(match[1]),
    C = Number(match[2]),
    h = (Number(match[3]) * Math.PI) / 180,
    a = C * Math.cos(h),
    b = C * Math.sin(h);
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3,
    m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3,
    s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  const clamp = (v: number) => Math.max(0, Math.min(1, v));
  return (
    0.2126 * clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) +
    0.7152 * clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) +
    0.0722 * clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
  );
}
const pairs = [
  ["foreground", "background"],
  ["card-foreground", "card"],
  ["foreground", "card"],
  ["popover-foreground", "popover"],
  ["primary-foreground", "primary"],
  ["secondary-foreground", "secondary"],
  ["muted-foreground", "card"],
  ["muted-foreground", "muted"],
  ["sidebar-foreground", "sidebar"],
  ["sidebar-primary-foreground", "sidebar-primary"],
  ["accent-foreground", "accent"],
  ["destructive", "background"],
  ["destructive", "muted"],
  ["success-foreground", "success"],
  ["warning-foreground", "warning"],
  ["danger-foreground", "danger"],
];
describe("official Neutral theme", () => {
  for (const mode of [":root", ".dark", ":root:not([data-theme])"])
    it(mode + " keeps opaque focus indicators at least 3:1 and preserves official Neutral input tokens", () => {
      const tokens = variables(mode);
      expect(tokens["sidebar-ring"]).toBe("var(--ring)");
      expect(tokens["input-ring"]).toBe(mode === ":root" ? "oklch(0.708 0 0)" : "oklch(0.556 0 0)");
      expect(tokens.input).toBe(mode === ":root" ? "oklch(0.922 0 0)" : "oklch(1 0 0 / 15%)");
      for (const surface of ["background", "card", "popover", "secondary", "muted", "accent", "sidebar", "sidebar-accent"]) {
        expect(contrast(luminance(tokens.ring!), luminance(tokens[surface]!))).toBeGreaterThanOrEqual(3);
      }
      expect(tokens.accent).not.toBe(tokens.muted);
      expect(tokens.accent).not.toBe(tokens.card);
      expect(tokens.accent).not.toBe(tokens.popover);
      expect(tokens["sidebar-accent"]).not.toBe(tokens.sidebar);
    });
  for (const mode of [":root", ".dark", ":root:not([data-theme])"])
    it.each(pairs)(
      mode + " keeps %s readable on %s",
      (foreground, background) => {
        const tokens = variables(mode);
        const values = [
          luminance(tokens[foreground]!),
          luminance(tokens[background]!),
        ].sort((a, b) => b - a);
        expect(
          (values[0]! + 0.05) / (values[1]! + 0.05),
        ).toBeGreaterThanOrEqual(4.5);
      },
    );
  it("provides system dark mode via color-scheme, light-dark(), Forced Colors Mode, and oklab color-mix", () => {
    const primitivesCss = readFileSync(resolve(process.cwd(), "web/src/styles/primitives.css"), "utf8");
    const stylesCss = readFileSync(resolve(process.cwd(), "web/src/styles.css"), "utf8");
    const checkoutCss = readFileSync(resolve(process.cwd(), "web/src/checkout/checkout-layout.css"), "utf8");
    expect(css).toContain("color-scheme: light dark;");
    expect(css).toContain("@supports (color: light-dark(white, black))");
    expect(css).toContain(":root:not([data-theme])");
    expect(css).toContain("@media (prefers-color-scheme: dark)");
    expect(css).not.toMatch(/data-palette|perpay:palette|status-refund/);
    expect(primitivesCss).toContain("@media (forced-colors: active)");
    expect(stylesCss).not.toMatch(/color-mix\(in oklch/i);
    expect(checkoutCss).not.toMatch(/color-mix\(in oklch/i);

    const supportsMatch = css.match(
      /@supports \(color: light-dark\(white, black\)\)\s*\{\s*:root\s*\{([\s\S]*?)\}\s*\}/,
    );
    expect(supportsMatch).not.toBeNull();
    const supportsVars = Object.fromEntries(
      [...supportsMatch![1]!.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((match) => [
        match[1]!,
        match[2]!.trim(),
      ]),
    );
    const darkRaw = rawVariables(".dark");
    const fallbackRaw = rawVariables(":root:not([data-theme])");
    expect(Object.keys(darkRaw).sort()).toEqual(Object.keys(supportsVars).sort());
    for (const [name, darkValue] of Object.entries(darkRaw)) {
      expect(fallbackRaw[name]).toBe(darkValue);
      if (name === "sidebar-ring") {
        expect(supportsVars[name]).toBe("var(--ring)");
        continue;
      }
      expect(supportsVars[name]).toBe(`light-dark(var(--${name}-light), var(--${name}-dark))`);
      expect(rootRaw[`${name}-light`]).toBeTruthy();
      expect(rootRaw[`${name}-dark`]).toBeTruthy();
    }
  });
});

// SVG opacity is composited in sRGB. For neutral colors all channels are equal,
// so encode/decode the luminance rather than blending linear-light luminances.
function neutralSrgb(color: string): number {
  expect(color).toMatch(/^oklch\([\d.]+ 0 0\)$/);
  const linear = luminance(color);
  return linear <= 0.0031308 ? linear * 12.92 : 1.055 * linear ** (1 / 2.4) - 0.055;
}
function neutralLuminance(srgb: number): number {
  return srgb <= 0.04045 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}
function contrast(first: number, second: number): number {
  const brighter = Math.max(first, second);
  const darker = Math.min(first, second);
  return (brighter + 0.05) / (darker + 0.05);
}

describe("neutral chart colors", () => {
  for (const mode of [":root", ".dark", ":root:not([data-theme])"])
    it.each(["muted", "card"])(mode + " keeps the amount bar distinct on %s", (surface) => {
      const tokens = variables(mode);
      expect(contrast(luminance(tokens["chart-1"]!), luminance(tokens[surface]!))).toBeGreaterThanOrEqual(3);
    });

  for (const mode of [":root", ".dark", ":root:not([data-theme])"])
    it.each([
      ["chart-1", "primary"],
      ["chart-2", "muted-foreground"],
    ])(mode + " keeps %s neutral and readable, including translucent marks", (series, semantic) => {
      const tokens = variables(mode);
      expect(tokens[series]).toBe(tokens[semantic]);
      const ink = neutralSrgb(tokens[series]!);
      const card = neutralSrgb(tokens.card!);
      const cursor = neutralSrgb(tokens.muted!) * 0.5 + card * 0.5;
      // Both idle and hovered columns retain at least 3:1 against their background.
      for (const background of [card, cursor]) {
        for (const opacity of [0.85, 1]) {
          const mark = ink * opacity + background * (1 - opacity);
          expect(contrast(neutralLuminance(mark), neutralLuminance(background))).toBeGreaterThanOrEqual(3);
        }
      }
      // Area outlines stay distinct from even the strongest part of the fill.
      const area = ink * 0.18 + card * 0.82;
      expect(contrast(neutralLuminance(ink), neutralLuminance(area))).toBeGreaterThanOrEqual(3);
    });

  it("uses the same series palette before and after dark-mode initialization", () => {
    const dark = variables(".dark");
    const fallback = variables(":root:not([data-theme])");
    for (const name of ["chart-1", "chart-2", "success", "success-foreground", "warning", "warning-foreground", "danger", "danger-foreground"]) expect(fallback[name]).toBe(dark[name]);
  });
});

describe("checkout brand accent presets", () => {
  const checkoutCss = readFileSync(resolve(process.cwd(), "web/src/checkout/checkout-layout.css"), "utf8");
  const accents = ["alipay", "emerald", "indigo", "violet", "rose", "amber"] as const;

  function blockVars(selector: string) {
    const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    const match = checkoutCss.match(new RegExp(escaped + "\\s*\\{([^}]*)\\}"));
    if (!match) throw new Error("Accent selector not found: " + selector);
    return Object.fromEntries(
      [...match[1]!.matchAll(/--([\w-]+):\s*([^;]+);/g)].map((m) => [m[1]!, m[2]!.trim()]),
    );
  }

  function mixOklabLuminance(primary: string, foreground: string, primaryWeight = 0.88): number {
    const parse = (color: string) => {
      const m = color.match(/oklch\(([\d.]+) ([\d.]+) ([\d.]+)/);
      if (!m) throw new Error("Expected OKLCH color: " + color);
      const L = Number(m[1]), C = Number(m[2]), h = (Number(m[3]) * Math.PI) / 180;
      return { L, a: C * Math.cos(h), b: C * Math.sin(h) };
    };
    const p = parse(primary), f = parse(foreground), fw = 1 - primaryWeight;
    const L = p.L * primaryWeight + f.L * fw;
    const a = p.a * primaryWeight + f.a * fw;
    const b = p.b * primaryWeight + f.b * fw;
    const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
    const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
    const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
    const clamp = (v: number) => Math.max(0, Math.min(1, v));
    return (
      0.2126 * clamp(4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s) +
      0.7152 * clamp(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s) +
      0.0722 * clamp(-0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s)
    );
  }

  const surface = ":is(.checkout-qr-dialog, [data-checkout-page])";
  const preset = surface + '[data-checkout-accent]:where(:not([data-checkout-accent="custom"]))';
  for (const accent of accents) {
    it.each([
      ["light", "", ":root"],
      ["dark", ".dark ", ".dark"],
      ["system-dark", ":root:not([data-theme]) ", ":root:not([data-theme])"],
    ] as const)(`${accent} (%s) keeps primary-foreground readable on idle and hover primary (>= 4.5:1)`, (_mode, prefix, themeMode) => {
      const colors = blockVars(`${surface}[data-checkout-accent="${accent}"]`);
      const mode = blockVars(prefix + preset);
      const tokens = resolveVariables({ ...colors, ...mode });
      if (prefix) expect(mode.primary).toBe("var(--checkout-preset-dark)");
      for (const name of ["checkout-accent-text", "checkout-accent-border", "checkout-accent-soft", "checkout-gradient-end"]) {
        expect(tokens[name]).toMatch(/^oklch\(/);
      }
      const themeTokens = variables(themeMode);
      const fgLum = luminance(tokens["primary-foreground"]!);
      expect(contrast(fgLum, luminance(tokens.primary!))).toBeGreaterThanOrEqual(4.5);
      expect(contrast(fgLum, mixOklabLuminance(tokens.primary!, themeTokens.foreground!, 0.88))).toBeGreaterThanOrEqual(4.5);
    });
  }

  it("overrides brand-accent hover mixing toward --foreground in checkout CSS and scopes it to buttons", () => {
    expect(checkoutCss).toContain("color-mix(in oklab, var(--primary) 88%, var(--foreground))");
    expect(checkoutCss).toContain('[data-slot="button"][data-variant="default"]');
    expect(checkoutCss).not.toMatch(/\[data-checkout-accent\][^\{]*(?<!\[data-slot="button"\])\[data-variant="default"\]/);
  });
});

it.each([
  { enabled: true, media: true },
  { enabled: false, media: true },
  { enabled: true, media: false },
  { enabled: false, media: false },
])("respects saved system mode only when theme selection is enabled ($enabled, matchMedia $media)", ({ enabled, media }) => {
  const script = readFileSync(resolve(process.cwd(), "web/public/theme.js"), "utf8");
  const page = document.implementation.createHTMLDocument();
  page.head.innerHTML = `<meta name="perpay-default-theme" content="dark">
    <meta name="perpay-theme-toggle" content="${enabled}">`;
  const tab = Object.assign(new EventTarget(), {
    matchMedia: media ? () => Object.assign(new EventTarget(), { matches: false }) : undefined,
    localStorage: { getItem: () => "system" },
  });
  runInNewContext(script, { window: tab, document: page });
  const expected = enabled ? "light" : "dark";
  expect(page.documentElement.dataset.theme).toBe(expected);
  for (const newValue of ["dark", "system", "invalid", null]) {
    tab.dispatchEvent(new StorageEvent("storage", { key: "perpay:theme", newValue }));
    expect(page.documentElement.dataset.theme).toBe(newValue === "system" ? expected : "dark");
  }
});
