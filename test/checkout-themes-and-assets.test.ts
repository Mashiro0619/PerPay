import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { deflateSync } from "node:zlib";
import jsQR from "jsqr";
import {
  CheckoutThemeError,
  CheckoutThemeStore,
  verifyCheckoutAssetBytes,
} from "../src/checkout-themes/index.ts";
import { createApp } from "../src/http/app.ts";
import { renderCollectionCodeSvg } from "../src/http/web/collection-code.ts";
import { createOrderRequestSchema } from "../src/orders/model.ts";
import {
  applyCheckoutThemeConfigToDisplay,
  DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
  exportCheckoutThemeJson,
  extractCheckoutThemeConfig,
  parseCheckoutThemeJson,
} from "../src/shared/checkout-display.ts";

const DEFAULT_DISPLAY = {
  ...DEFAULT_SITE_CHECKOUT_DISPLAY_EXTRAS,
  checkout_name: "默认商店",
  checkout_help_url: null,
  checkout_show_product_name: true,
};
const DEFAULT_THEME_CONFIG = extractCheckoutThemeConfig(DEFAULT_DISPLAY);
import {
  buildCheckoutCustomThemeCss,
  calibrateQrForegroundColor,
  contrastRatio,
  deriveBrandColorPalette,
  normalizeCheckoutHexColor,
} from "../src/shared/checkout-theme-color.ts";
import { sanitizeCheckoutCustomCss } from "../src/shared/checkout-custom-css.ts";
import { renderQrCodeSvg } from "../src/shared/qr-svg.ts";
import { HTTP_TEST_ADMIN_PASSWORD } from "./http-fixture.ts";
import { checkoutHttpServices, createSitePaymentFixture } from "./site-payment-fixture.ts";
import { makePng, pngChunk } from "./png-fixture.ts";

function makeStaticVp8lWebp(width: number, height: number): Uint8Array {
  // Minimal valid lossless WebP VP8L header (width-1 in 14 bits, height-1 in 14 bits).
  const payload = new Uint8Array(8);
  payload[0] = 0x2f; // VP8L signature
  const packed = ((width - 1) & 0x3fff) | (((height - 1) & 0x3fff) << 14);
  payload[1] = packed & 0xff;
  payload[2] = (packed >>> 8) & 0xff;
  payload[3] = (packed >>> 16) & 0xff;
  payload[4] = (packed >>> 24) & 0xff;
  const totalPayload = 4 + 8 + payload.length;
  const out = new Uint8Array(8 + totalPayload);
  const view = new DataView(out.buffer);
  out.set(Buffer.from("RIFF", "ascii"), 0);
  view.setUint32(4, totalPayload, true);
  out.set(Buffer.from("WEBP", "ascii"), 8);
  out.set(Buffer.from("VP8L", "ascii"), 12);
  view.setUint32(16, payload.length, true);
  out.set(payload, 20);
  return out;
}

function makeVp8xWebp(
  width: number,
  height: number,
  flags: number,
  frameWidth = width,
  frameHeight = height,
): Uint8Array {
  const vp8x = new Uint8Array(10);
  vp8x[0] = flags;
  const wm1 = width - 1;
  const hm1 = height - 1;
  vp8x[4] = wm1 & 0xff;
  vp8x[5] = (wm1 >>> 8) & 0xff;
  vp8x[6] = (wm1 >>> 16) & 0xff;
  vp8x[7] = hm1 & 0xff;
  vp8x[8] = (hm1 >>> 8) & 0xff;
  vp8x[9] = (hm1 >>> 16) & 0xff;

  const vp8l = new Uint8Array(8);
  vp8l[0] = 0x2f;
  const fwm1 = frameWidth - 1;
  const fhm1 = frameHeight - 1;
  const packed = (fwm1 & 0x3fff) | ((fhm1 & 0x3fff) << 14);
  vp8l[1] = packed & 0xff;
  vp8l[2] = (packed >>> 8) & 0xff;
  vp8l[3] = (packed >>> 16) & 0xff;
  vp8l[4] = (packed >>> 24) & 0xff;

  const riffSize = 4 + (8 + vp8x.length) + (8 + vp8l.length);
  const out = new Uint8Array(8 + riffSize);
  const view = new DataView(out.buffer);
  out.set(Buffer.from("RIFF", "ascii"), 0);
  view.setUint32(4, riffSize, true);
  out.set(Buffer.from("WEBP", "ascii"), 8);
  out.set(Buffer.from("VP8X", "ascii"), 12);
  view.setUint32(16, vp8x.length, true);
  out.set(vp8x, 20);
  const vp8lOffset = 20 + vp8x.length;
  out.set(Buffer.from("VP8L", "ascii"), vp8lOffset);
  view.setUint32(vp8lOffset + 4, vp8l.length, true);
  out.set(vp8l, vp8lOffset + 8);
  return out;
}

/** Rasterizes `<rect>` elements produced by `renderQrCodeSvg` into RGBA pixels for `jsqr`. */
function rasterizeQrSvg(svg: string): { data: Uint8ClampedArray; width: number; height: number } {
  const vbMatch = svg.match(/viewBox="0 0 (\d+) (\d+)"/);
  assert.ok(vbMatch, "QR SVG missing viewBox");
  const width = Number(vbMatch[1]);
  const height = Number(vbMatch[2]);
  const data = new Uint8ClampedArray(width * height * 4);
  data.fill(255);

  const fillHex = (hex: string): [number, number, number] => {
    const clean = hex.replace("#", "");
    return [
      Number.parseInt(clean.slice(0, 2), 16),
      Number.parseInt(clean.slice(2, 4), 16),
      Number.parseInt(clean.slice(4, 6), 16),
    ];
  };

  // Track inherited <g fill="..."> color.
  const tokenRegex = /<g\b[^>]*\bfill="(#[0-9a-fA-F]{6})"[^>]*>|<\/g>|<rect\b[^>]*\/?>/g;
  let currentGroupFill: string | null = null;
  let match: RegExpExecArray | null;
  while ((match = tokenRegex.exec(svg)) !== null) {
    const token = match[0];
    if (token.startsWith("<g")) {
      currentGroupFill = match[1] ?? null;
      continue;
    }
    if (token === "</g>") {
      currentGroupFill = null;
      continue;
    }
    const fillMatch = token.match(/\bfill="(#[0-9a-fA-F]{6})"/);
    const fill = fillMatch?.[1] ?? currentGroupFill;
    if (!fill) continue;
    const x = Number(token.match(/\bx="([\d.]+)"/)?.[1] ?? "0");
    const y = Number(token.match(/\by="([\d.]+)"/)?.[1] ?? "0");
    const w = Number(token.match(/\bwidth="([\d.]+)"/)?.[1] ?? String(width));
    const h = Number(token.match(/\bheight="([\d.]+)"/)?.[1] ?? String(height));
    const [r, g, b] = fillHex(fill);
    const x0 = Math.max(0, Math.floor(x));
    const y0 = Math.max(0, Math.floor(y));
    const x1 = Math.min(width, Math.ceil(x + w));
    const y1 = Math.min(height, Math.ceil(y + h));
    for (let py = y0; py < y1; py += 1) {
      for (let px = x0; px < x1; px += 1) {
        const idx = (py * width + px) * 4;
        data[idx] = r;
        data[idx + 1] = g;
        data[idx + 2] = b;
        data[idx + 3] = 255;
      }
    }
  }
  return { data, width, height };
}

function parseCookies(response: Response): Map<string, string> {
  const cookies = new Map<string, string>();
  const setCookies = response.headers.getSetCookie();
  for (const header of setCookies) {
    const first = header.split(";")[0] ?? "";
    const eq = first.indexOf("=");
    if (eq > 0) {
      cookies.set(first.slice(0, eq).trim(), first.slice(eq + 1).trim());
    }
  }
  return cookies;
}

async function loginAdmin(app: ReturnType<typeof createApp>, origin = "http://localhost:6190") {
  const res = await app.request("/api/admin/v1/session/login", {
    method: "POST",
    headers: {
      "content-type": "application/json",
      origin,
    },
    body: JSON.stringify({ password: HTTP_TEST_ADMIN_PASSWORD }),
  });
  assert.equal(res.status, 200, await res.clone().text());
  const cookies = parseCookies(res);
  const csrf = cookies.get("perpay_csrf") ?? cookies.get("__Host-perpay_csrf");
  assert.ok(csrf, "missing admin csrf cookie");
  const cookieHeader = Array.from(cookies.entries())
    .map(([k, v]) => `${k}=${v}`)
    .join("; ");
  return {
    origin,
    csrf,
    cookieHeader,
    headers(extra: Record<string, string> = {}) {
      return {
        cookie: cookieHeader,
        origin,
        "x-csrf-token": csrf,
        ...extra,
      };
    },
  };
}

function createTestHttpApp(
  f: Awaited<ReturnType<typeof createSitePaymentFixture>>,
  options: { readonly demoMode?: boolean; readonly checkoutThemes: CheckoutThemeStore },
) {
  return createApp({ ...checkoutHttpServices(f), demoMode: false, ...options });
}

describe("checkout custom color calibration & theme JSON", () => {
  it("preserves the first passing 2% lightness step for saved themes and QR colors", () => {
    assert.equal(deriveBrandColorPalette("#767676").light.primary, "#767676");
    assert.equal(deriveBrandColorPalette("#777777").light.primary, "#727272");
    const { light, dark } = deriveBrandColorPalette("#1677ff");
    assert.equal(light.gradientEnd, "#0776b2");
    assert.equal(dark.gradientEnd, "#0776b3");
    assert.equal(deriveBrandColorPalette("#000000").dark.accentText, "#949494");
    assert.equal(calibrateQrForegroundColor("#ffffff"), "#4c4c4c");
  });

  it("calibrates WCAG AA contrast (>= 4.5:1) across extreme arbitrary hex colors", () => {
    const samples = [
      "#000000",
      "#ffffff",
      "#ffeb3b",
      "#1677ff",
      "#7c3aed",
      "#0f172a",
      "#f97316",
      "#e11d48",
      "#84cc16",
      "#94a3b8",
    ];
    for (const hex of samples) {
      const palette = deriveBrandColorPalette(hex);
      assert.equal(palette.source, hex);
      assert.ok(
        contrastRatio(palette.light.primary, palette.light.primaryForeground) >= 4.5,
        `light button contrast failed for ${hex}: ${palette.light.primary} on ${palette.light.primaryForeground}`,
      );
      assert.ok(
        contrastRatio(palette.dark.primary, palette.dark.primaryForeground) >= 4.5,
        `dark button contrast failed for ${hex}: ${palette.dark.primary} on ${palette.dark.primaryForeground}`,
      );
      assert.ok(
        contrastRatio(palette.light.accentText, "#ffffff") >= 4.5,
        `light accentText contrast failed for ${hex}`,
      );
      assert.ok(
        contrastRatio(palette.dark.accentText, "#121214") >= 4.5,
        `dark accentText contrast failed for ${hex}`,
      );
    }
    // Vibrant Alipay blue (#1677ff) must calibrate to crisp white foreground >= 4.5:1 in both light & dark modes.
    const alipayPalette = deriveBrandColorPalette("#1677ff");
    assert.equal(alipayPalette.light.primaryForeground, "#ffffff");
    assert.ok(contrastRatio(alipayPalette.light.primary, "#ffffff") >= 4.5);
    assert.equal(alipayPalette.dark.primaryForeground, "#ffffff");
    assert.ok(contrastRatio(alipayPalette.dark.primary, "#ffffff") >= 4.5);
    assert.equal(normalizeCheckoutHexColor("  #1677FF "), "#1677ff");
    assert.equal(normalizeCheckoutHexColor(""), null);
    assert.equal(normalizeCheckoutHexColor("rgb(0,0,0)"), undefined);
    assert.equal(normalizeCheckoutHexColor("#123"), undefined);
  });

  it("emits strictly scoped CSS variables and prevents light custom canvas from bleeding into dark mode", () => {
    const css = buildCheckoutCustomThemeCss({
      brandColor: "#7c3aed",
      bgColorLight: "#faf5ff",
      bgColorDark: "#120d1d",
      bgBlur: 8,
      bgOverlay: 30,
    });
    assert.match(css, /\.checkout-page, :root \{/);
    assert.match(css, /:root:not\(\.dark\) \.checkout-page, :root:not\(\.dark\) \{/);
    assert.match(css, /:root\.dark \.checkout-page, :root\.dark \{/);
    assert.match(css, /--checkout-bg-blur: 8px;/);
    assert.match(css, /--checkout-bg-overlay-alpha: 0\.3;/);

    const lightOnlyBg = buildCheckoutCustomThemeCss({
      bgColorLight: "#f4f8ff",
      bgColorDark: null,
    });
    assert.match(lightOnlyBg, /^:root:not\(\.dark\)/m);
    assert.doesNotMatch(lightOnlyBg, /^\.checkout-page, :root \{/m);
    assert.doesNotMatch(lightOnlyBg, /:root\.dark/);

    const rejected = buildCheckoutCustomThemeCss({
      brandColor: "red; } body { display: none; }",
      bgColorLight: "javascript:alert(1)",
      bgColorDark: null,
      bgBlur: 0,
      bgOverlay: null,
    });
    assert.equal(rejected, "");
  });

  it("exports and imports safe versioned theme JSON while stripping private site identity", () => {
    const exportedJson = exportCheckoutThemeJson(
      {
        ...DEFAULT_DISPLAY,
        checkout_name: "Secret Merchant",
        checkout_help_url: "https://secret.example/help",
        checkout_logo_png_base64: "AAAA",
        checkout_desktop_layout: "banner",
        checkout_brand_color: "#7c3aed",
        checkout_auto_return_seconds: 3,
        checkout_notice: "来源网站公告",
        checkout_confirmed_guide: { title: "来源网站", body: null, cta_label: "领取", cta_url: "https://secret.example/redeem" },
        checkout_trust_badges: ["官方直连", "自动发货"],
      },
      "暗夜渐变",
    );
    assert.ok(!exportedJson.includes("Secret Merchant"));
    assert.ok(!exportedJson.includes("secret.example"));

    const parsed = parseCheckoutThemeJson(exportedJson);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.name, "暗夜渐变");
      assert.equal(parsed.config.checkout_desktop_layout, "banner");
      assert.equal(parsed.config.checkout_brand_color, "#7c3aed");
      assert.ok(!("checkout_trust_badges" in parsed.config));
      assert.ok(!("checkout_auto_return_seconds" in parsed.config));
      assert.ok(!exportedJson.includes("来源网站"));
    }
    const legacy = {
      checkout_notice: "来源网站公告",
      checkout_support_qr_label: "来源客服",
      checkout_auto_return_seconds: 3,
      checkout_confirmed_guide: { title: "来源网站", cta_url: "https://secret.example/redeem" },
      checkout_desktop_layout: "receipt" as const,
    };
    const imported = parseCheckoutThemeJson(JSON.stringify(legacy));
    assert.ok(imported.ok);
    assert.deepEqual(imported.config, { checkout_desktop_layout: "receipt" });
    const target = { ...DEFAULT_DISPLAY, checkout_notice: "本站公告", checkout_auto_return_seconds: null };
    assert.deepEqual(applyCheckoutThemeConfigToDisplay(target, legacy), {
      ...target, checkout_desktop_layout: "receipt",
    });
    assert.equal(parseCheckoutThemeJson("not-json").ok, false);
    assert.equal(
      parseCheckoutThemeJson(JSON.stringify({ schema: "unknown.schema.v99", config: {} })).ok,
      false,
    );
  });
});

describe("checkout asset binary validation", () => {
  it("checks the full PNG stream within the supplied byte range and applies each asset's limits", () => {
    const png = makePng(320, 80, 0x42);
    const framed = Buffer.concat([Buffer.of(1, 2), png, Buffer.of(3)]);
    const banner = framed.subarray(2, -1);
    assert.deepEqual(verifyCheckoutAssetBytes(banner, "banner")?.bytes, banner);
    assert.equal(verifyCheckoutAssetBytes(banner, "background"), null);

    // A second zlib stream has a valid chunk CRC but must not be ignored by the decoder.
    const extraStream = Buffer.concat([
      banner.subarray(0, -12),
      pngChunk("IDAT", deflateSync(Buffer.of(0))),
      banner.subarray(-12),
    ]);
    assert.equal(verifyCheckoutAssetBytes(extraStream, "banner"), null);
  });

  it("accepts static PNG and static WebP (VP8L / VP8X) and rejects animated WebP & malformed binaries", () => {
    const validBannerPng = makePng(640, 240, 0x42);
    const verifiedPng = verifyCheckoutAssetBytes(validBannerPng, "banner");
    assert.ok(verifiedPng);
    assert.equal(verifiedPng.mimeType, "image/png");
    assert.equal(verifiedPng.width, 640);
    assert.equal(verifiedPng.height, 240);

    const validWebp = makeStaticVp8lWebp(800, 320);
    const verifiedWebp = verifyCheckoutAssetBytes(validWebp, "banner");
    assert.ok(verifiedWebp);
    assert.equal(verifiedWebp.mimeType, "image/webp");
    assert.equal(verifiedWebp.width, 800);
    assert.equal(verifiedWebp.height, 320);

    const validVp8x = makeVp8xWebp(400, 400, 0x10); // alpha only, no animation/EXIF/XMP
    assert.ok(verifyCheckoutAssetBytes(validVp8x, "support_qr"));

    // Animated WebP (VP8X bit 0x02) must be rejected.
    const animatedWebp = makeVp8xWebp(400, 400, 0x02);
    assert.equal(verifyCheckoutAssetBytes(animatedWebp, "support_qr"), null);

    // EXIF / XMP metadata flags (0x08 / 0x04) must be rejected.
    assert.equal(verifyCheckoutAssetBytes(makeVp8xWebp(400, 400, 0x08), "support_qr"), null);
    assert.equal(verifyCheckoutAssetBytes(makeVp8xWebp(400, 400, 0x04), "support_qr"), null);

    // Too small or too large dimensions must be rejected.
    assert.equal(verifyCheckoutAssetBytes(makePng(16, 16, 0x42), "banner"), null);
    assert.equal(verifyCheckoutAssetBytes(makeStaticVp8lWebp(2000, 2000), "support_qr"), null);

    // Corrupted PNG deflate stream must be rejected.
    const corrupted = new Uint8Array(validBannerPng);
    const corruptIdx = corrupted.length - 18;
    corrupted[corruptIdx] = (corrupted[corruptIdx] ?? 0) ^ 0xff;
    assert.equal(verifyCheckoutAssetBytes(corrupted, "banner"), null);

    // P2-1: WebP VP8X decompression bomb (400x400 canvas wrapping 16384x16384 VP8L frame) must be rejected.
    assert.equal(verifyCheckoutAssetBytes(makeVp8xWebp(400, 400, 0x10, 16384, 16384), "support_qr"), null);
    // Reserved VP8X flag bits (0x80, 0x01) must be rejected.
    assert.equal(verifyCheckoutAssetBytes(makeVp8xWebp(400, 400, 0x80), "support_qr"), null);
    assert.equal(verifyCheckoutAssetBytes(makeVp8xWebp(400, 400, 0x01), "support_qr"), null);
    // Non-zero reserved VP8X bytes (21..23) must be rejected.
    const badReserved = makeVp8xWebp(400, 400, 0x10);
    badReserved[21] = 0x01;
    assert.equal(verifyCheckoutAssetBytes(badReserved, "support_qr"), null);
  });
});

describe("QR code beautifier scannability", () => {
  const payload = "https://qr.alipay.com/fkx1234567890abcdef";

  for (const dotStyle of ["square", "rounded"] as const) {
    for (const centerBadge of ["none", "alipay", "logo"] as const) {
      it(`renders scannable QR SVG for dotStyle=${dotStyle}, centerBadge=${centerBadge}`, () => {
        const svg = renderQrCodeSvg(payload, { dotStyle, centerBadge });
        assert.ok(svg.startsWith("<svg"));
        if (dotStyle === "rounded") {
          assert.match(svg, /rx="/);
        }
        if (centerBadge === "alipay") {
          assert.ok(svg.includes("#1677ff"));
        }

        // Default square+none uses uqr's `<path>`; custom modes use `<rect>` which we rasterize and decode via jsQR!
        if (dotStyle !== "square" || centerBadge !== "none") {
          const { data, width, height } = rasterizeQrSvg(svg);
          const decodeQr = (
            typeof jsQR === "function" ? jsQR : jsQR.default
          ) as (
            rgba: Uint8ClampedArray,
            w: number,
            h: number,
          ) => { readonly data: string } | null;
          const decoded = decodeQr(data, width, height);
          assert.ok(decoded, `jsQR failed to decode dotStyle=${dotStyle}, centerBadge=${centerBadge}`);
          assert.equal(decoded.data, payload);
        }

        // Cached server renderer returns identical output.
        assert.equal(renderCollectionCodeSvg(payload, { dotStyle, centerBadge }), svg);
      });
    }
  }
});

describe("CheckoutThemeStore lifecycle, syncing, and site->theme asset fallback", () => {
  it("does not lose a theme binding or its assets when a required write was ignored", async () => {
    const f = await createSitePaymentFixture();
    try {
      const store = new CheckoutThemeStore(f.database);
      const audit = { actorId: "admin" };
      const theme = store.create({ name: "回滚检查", theme_config: DEFAULT_THEME_CONFIG }, audit);
      const id = theme.theme_id;
      const site = f.createSite("已绑定");
      const configuration = structuredClone(site.configuration);
      configuration.policy.display.checkout_theme_id = id;
      const bound = f.sites.update(site.clientId, { revision: site.revision, configuration }, audit);
      const asset = store.upsertAsset("theme", id, "banner", makePng(640, 220, 71), null, audit);
      const remove = () => store.delete(id, { revision: theme.revision }, audit);
      for (const action of ["UPDATE ON sites", "DELETE ON checkout_assets", "DELETE ON checkout_themes"]) {
        f.database.write(db => db.exec(`CREATE TEMP TRIGGER skip BEFORE ${action} BEGIN SELECT RAISE(IGNORE); END`));
        assert.throws(remove);
        assert.deepEqual(f.sites.get(site.clientId), bound);
        assert.equal(store.get(id)?.assets.banner_version, asset.version);
        f.database.write(db => db.exec("DROP TRIGGER temp.skip"));
      }
      f.database.write(db => db.exec("CREATE TEMP TRIGGER skip BEFORE INSERT ON checkout_assets BEGIN SELECT RAISE(IGNORE); END"));
      assert.throws(() => store.create({
        name: "克隆检查", theme_config: DEFAULT_THEME_CONFIG,
        clone_assets_from: { owner_type: "site", owner_id: site.clientId },
      }, audit));
      assert.equal(store.list().length, 1);
      f.database.write(db => db.exec("DROP TRIGGER temp.skip"));
      assert.equal(remove().unbound_site_count, 1);
      assert.equal(f.sites.get(site.clientId)?.configuration.policy.display.checkout_theme_id, null);
    } finally { f.close(); }
  });

  it("records the stored site name when removing a theme from a legacy configuration", async () => {
    const f = await createSitePaymentFixture();
    try {
      const store = new CheckoutThemeStore(f.database);
      const audit = { actorId: "admin" };
      const theme = store.create({ name: "历史主题", theme_config: DEFAULT_THEME_CONFIG }, audit);
      const site = f.createSite("历史网站");
      const configuration = structuredClone(site.configuration);
      configuration.policy.display.checkout_theme_id = theme.theme_id;
      // SQLite and JavaScript decode an unpaired JSON surrogate differently.
      const raw = JSON.stringify({ ...configuration, name: "旧\ud800站" });
      f.database.write(db => db.prepare(
        "UPDATE sites SET configuration = ?, revision = revision + 1 WHERE client_id = ?",
      ).run(raw, site.clientId));

      store.delete(theme.theme_id, { revision: theme.revision }, audit);
      const row = f.database.read(db => db.prepare(`
        SELECT c.site_name, json_extract(s.configuration, '$.name') AS stored
          FROM audit_events e JOIN audit_event_context c USING(event_id)
          JOIN sites s ON s.client_id = c.site_id
         WHERE e.action = 'site.checkout_theme_unbound' AND s.client_id = ?
      `).get(site.clientId));
      assert.ok(row?.stored);
      assert.equal(row.site_name, row.stored);
    } finally { f.close(); }
  });

  it("supports theme CRUD, 409 revision checks, cloning assets, syncing bound sites without clobbering identity, and safe unbinding on delete", async () => {
    const f = await createSitePaymentFixture();
    try {
      const store = new CheckoutThemeStore(f.database);
      const site = f.createSite("BrandStore");
      const logoBase64 = Buffer.from(makePng(32, 32, 0x11)).toString("base64");
      const bannerPng = makePng(640, 220, 0x33);
      const supportQrPng = makePng(240, 240, 0x55);

      // Attach banner to site, then create theme cloning site's assets.
      const uploadedBanner = store.upsertAsset("site", site.clientId, "banner", bannerPng, null, {
        actorId: "admin",
      });
      assert.equal(uploadedBanner.asset_kind, "banner");
      assert.equal(uploadedBanner.width, 640);

      const theme = store.create(
        {
          name: "会员卡片主题",
          description: "统一样式",
          theme_config: {
            ...DEFAULT_THEME_CONFIG,
            checkout_desktop_layout: "banner",
            checkout_brand_color: "#7c3aed",
            checkout_theme_mode: "dark",
          },
          clone_assets_from: { owner_type: "site", owner_id: site.clientId },
        },
        { actorId: "admin" },
      );
      assert.equal(theme.revision, 0);
      assert.equal(theme.assets.banner_version, uploadedBanner.version);

      // Upload support_qr only on the theme, remove banner from site so site falls back to theme.
      const themeSupportQr = store.upsertAsset("theme", theme.theme_id, "support_qr", supportQrPng, null, {
        actorId: "admin",
      });
      assert.equal(store.deleteAsset("site", site.clientId, "banner", uploadedBanner.version, { actorId: "admin" }), true);

      // Bind site to theme while setting per-site identity fields.
      const boundSite = f.sites.update(
        site.clientId,
        {
          revision: site.revision,
          configuration: {
            ...site.configuration,
            policy: {
              ...site.configuration.policy,
              display: {
                ...site.configuration.policy.display,
                checkout_name: "站点独有名称",
                checkout_help_url: "https://brand.example/support",
                checkout_logo_png_base64: logoBase64,
                checkout_theme_id: theme.theme_id,
              },
            },
          },
        },
        { actorId: "admin" },
      );
      assert.equal(boundSite.configuration.policy.display.checkout_theme_id, theme.theme_id);

      // Even old themes with a support QR must never supply it to a website.
      const resolvedVersions = store.resolveSiteAssetVersions(site.clientId, theme.theme_id);
      assert.equal(resolvedVersions.banner_version, uploadedBanner.version);
      assert.ok(themeSupportQr.version);
      const listed = store.list().find((item) => item.theme_id === theme.theme_id);
      assert.deepEqual(listed, store.get(theme.theme_id));
      assert.equal(listed?.bound_site_count, 1);
      assert.equal(listed?.assets.banner_version, uploadedBanner.version);
      assert.equal(listed?.assets.support_qr_version, themeSupportQr.version);
      assert.equal(resolvedVersions.support_qr_version, null);
      assert.equal(store.resolveSiteAsset(site.clientId, theme.theme_id, "support_qr"), null);
      const inherited = store.resolveSiteAsset(site.clientId, theme.theme_id, "banner");
      assert.equal(inherited?.owner_type, "theme");
      const other = store.getAsset("theme", theme.theme_id, "banner")!;
      inherited.content.fill(0);
      assert.deepEqual(other.content, new Uint8Array(bannerPng));
      assert.deepEqual(store.resolveSiteAsset(site.clientId, theme.theme_id, "banner")?.content, other.content);

      // Stale revision fails with theme_revision_conflict.
      assert.throws(
        () =>
          store.update(
            theme.theme_id,
            {
              revision: 99,
              name: "冲突测试",
              description: null,
              theme_config: theme.theme_config,
            },
            { actorId: "admin" },
          ),
        (err: unknown) => err instanceof CheckoutThemeError && err.code === "theme_revision_conflict",
      );

      // Updating the library cannot overwrite published sites. Sync requires a fresh preview.
      const updated = store.update(
        theme.theme_id,
        {
          revision: 0,
          name: "会员票据主题",
          description: "同步测试",
          theme_config: {
            ...theme.theme_config,
            checkout_desktop_layout: "receipt",
            checkout_brand_color: "#059669",
          },
        },
        { actorId: "admin" },
      );
      assert.equal(updated.theme.revision, 1);
      assert.equal(updated.synced_site_count, 0);
      assert.equal(f.sites.get(site.clientId)?.revision, boundSite.revision);
      const stale = store.previewSync(theme.theme_id);
      assert.deepEqual(stale.sites.map((row) => row.client_id), [site.clientId]);
      assert.ok(stale.sites[0]?.changed_fields.includes("checkout_desktop_layout"));
      const local = f.sites.update(site.clientId, {
        revision: boundSite.revision,
        configuration: {
          ...boundSite.configuration,
          policy: {
            ...boundSite.configuration.policy,
            display: {
              ...boundSite.configuration.policy.display,
              checkout_auto_return_seconds: 9,
              checkout_notice: "本站专用公告",
              checkout_support_qr_label: "本站客服",
              checkout_confirmed_guide: { title: "本站商品", body: null, cta_label: "领取", cta_url: "https://brand.example/download" },
            },
          },
        },
      }, { actorId: "admin" });
      const sync = (preview: ReturnType<typeof store.previewSync>) => store.syncBoundSites(
        theme.theme_id, { revision: preview.revision, preview_token: preview.preview_token }, { actorId: "admin" },
      );
      assert.throws(() => sync(stale),
        (err: unknown) => err instanceof CheckoutThemeError && err.code === "theme_revision_conflict",
      );
      assert.equal(f.sites.get(site.clientId)?.revision, local.revision);
      assert.equal(sync(store.previewSync(theme.theme_id)).synced_site_count, 1);
      assert.equal(sync(store.previewSync(theme.theme_id)).synced_site_count, 0);

      const syncedSite = f.sites.get(site.clientId);
      assert.ok(syncedSite);
      assert.equal(syncedSite.revision, local.revision + 1);
      assert.equal(syncedSite.configuration.policy.display.checkout_notice, "本站专用公告");
      assert.equal(syncedSite.configuration.policy.display.checkout_auto_return_seconds, 9);
      assert.equal(syncedSite.configuration.policy.display.checkout_support_qr_label, "本站客服");
      assert.equal(syncedSite.configuration.policy.display.checkout_confirmed_guide?.cta_url, "https://brand.example/download");
      assert.equal(syncedSite.configuration.policy.display.checkout_desktop_layout, "receipt");
      assert.equal(syncedSite.configuration.policy.display.checkout_brand_color, "#059669");
      assert.equal(syncedSite.configuration.policy.display.checkout_name, "站点独有名称");
      assert.equal(syncedSite.configuration.policy.display.checkout_help_url, "https://brand.example/support");
      assert.equal(syncedSite.configuration.policy.display.checkout_logo_png_base64, logoBase64);

      // Deleting the theme safely unbinds the site and removes theme assets.
      const del = store.delete(theme.theme_id, { revision: 1 }, { actorId: "admin" });
      assert.equal(del.unbound_site_count, 1);
      assert.equal(store.get(theme.theme_id), null);
      assert.equal(store.getAsset("theme", theme.theme_id, "banner"), null);
      assert.equal(f.sites.get(site.clientId)?.configuration.policy.display.checkout_theme_id, null);

      // Deleting a site also removes its own checkout_assets.
      store.upsertAsset("site", site.clientId, "banner", bannerPng, null, { actorId: "admin" });
      assert.ok(store.getAsset("site", site.clientId, "banner"));
      const latestSite = f.sites.get(site.clientId)!;
      f.sites.delete(site.clientId, latestSite.revision, { actorId: "admin" });
      assert.equal(store.getAsset("site", site.clientId, "banner"), null);
    } finally {
      f.close();
    }
  });
});

describe("Checkout Studio preview route, Theme Library & Asset HTTP endpoints", () => {
  it("rejects stale or missing versions for creating, replacing and deleting a site's support QR", async () => {
    const f = await createSitePaymentFixture();
    try {
      const checkoutThemes = new CheckoutThemeStore(f.database);
      const app = createTestHttpApp(f, { checkoutThemes });
      const auth = await loginAdmin(app);
      const path = "/api/admin/v1/checkout-assets/site/default/support_qr";
      const change = (version: string | undefined, shade?: number) => app.request(
        path + (version === undefined ? "" : `?expected_version=${version}`),
        {
          method: shade === undefined ? "DELETE" : "PUT",
          headers: auth.headers({ "content-type": "image/png" }),
          ...(shade !== undefined ? { body: Buffer.from(makePng(280, 280, shade)) } : {}),
        },
      );
      const current = () => checkoutThemes.getAssetVersions("site", "default").support_qr_version;
      assert.equal((await change(undefined, 11)).status, 422);
      assert.equal((await change("none", 11)).status, 200);
      const first = current()!;
      assert.equal((await change("none", 22)).status, 409);
      assert.equal((await change(first, 22)).status, 200);
      const second = current()!;
      assert.notEqual(first, second);
      assert.equal((await change(first, 33)).status, 409);
      assert.equal((await change(first)).status, 409);
      assert.equal((await change(undefined)).status, 422);
      assert.equal(current(), second);
      assert.equal((await change(second)).status, 204);
      assert.equal((await change(second, 44)).status, 409);
      assert.equal(current(), null);
    } finally { f.close(); }
  });

  it("enforces auth + CSP boundaries on /admin/checkout-preview vs /admin/ vs /checkout/:token and serves theme/asset endpoints", async () => {
    const f = await createSitePaymentFixture();
    try {
      const checkoutThemes = new CheckoutThemeStore(f.database);
      const app = createTestHttpApp(f, { checkoutThemes });

      // 1. Unauthenticated /admin/checkout-preview is rejected (401).
      const unauthPreview = await app.request("/admin/checkout-preview");
      assert.equal(unauthPreview.status, 401);

      const auth = await loginAdmin(app);

      // 2. Authenticated /admin/checkout-preview returns SAMEORIGIN + frame-ancestors 'self' + blob img-src.
      const previewRes = await app.request("/admin/checkout-preview", {
        headers: { cookie: auth.cookieHeader },
      });
      assert.equal(previewRes.status, 200);
      assert.equal(previewRes.headers.get("x-frame-options"), "SAMEORIGIN");
      const previewCsp = previewRes.headers.get("content-security-policy") ?? "";
      assert.match(previewCsp, /frame-ancestors 'self'/);
      assert.match(previewCsp, /img-src 'self' blob:/);
      assert.match(previewCsp, /style-src-attr 'none'/);
      const previewHtml = await previewRes.text();
      assert.ok(previewHtml.includes("&quot;previewMode&quot;:true"));

      // 3. Create theme via Admin API + upload binary banner asset + bind to site.
      const createThemeRes = await app.request("/api/admin/v1/checkout-themes", {
        method: "POST",
        headers: auth.headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          name: "暗夜紫主题",
          description: "HTTP 集成测试",
          theme_config: {
            ...DEFAULT_THEME_CONFIG,
            checkout_desktop_layout: "banner",
            checkout_theme_mode: "dark",
            checkout_brand_color: "#7c3aed",
            checkout_qr_dot_style: "rounded",
            checkout_qr_center_badge: "alipay",
            checkout_trust_badges: ["官方直连", "自动发货"],
          },
        }),
      });
      assert.equal(createThemeRes.status, 201, await createThemeRes.clone().text());
      const createdThemeBody = (await createThemeRes.json()) as {
        data: { theme_id: string; revision: number };
      };
      const themeId = createdThemeBody.data.theme_id;

      const bannerPng = makePng(640, 220, 0x22);
      const uploadRes = await app.request(
        `/api/admin/v1/checkout-assets/theme/${themeId}/banner?expected_version=none`,
        {
          method: "PUT",
          headers: auth.headers({ "content-type": "image/png" }),
          body: Buffer.from(bannerPng),
        },
      );
      assert.equal(uploadRes.status, 200, await uploadRes.clone().text());
      const uploadedMeta = (await uploadRes.json()) as {
        data: { version: string; width: number; height: number };
      };
      assert.equal(uploadedMeta.data.width, 640);

      // Admin binary GET returns the uploaded bytes with nosniff.
      const adminAssetGet = await app.request(
        `/api/admin/v1/checkout-assets/theme/${themeId}/banner`,
        { headers: { cookie: auth.cookieHeader } },
      );
      assert.equal(adminAssetGet.status, 200);
      assert.equal(adminAssetGet.headers.get("content-type"), "image/png");
      assert.equal(adminAssetGet.headers.get("x-content-type-options"), "nosniff");
      assert.deepEqual(new Uint8Array(await adminAssetGet.arrayBuffer()), bannerPng);

      // Bind default site to theme and sync.
      const site = f.sites.get("default")!;
      f.sites.update(
        "default",
        {
          revision: site.revision,
          configuration: {
            ...site.configuration,
            policy: {
              ...site.configuration.policy,
              display: {
                ...site.configuration.policy.display,
                checkout_theme_id: themeId,
              },
            },
          },
        },
        { actorId: "admin" },
      );
      const preview = await app.request(`/api/admin/v1/checkout-themes/${themeId}/sync-preview`, {
        headers: { cookie: auth.cookieHeader },
      });
      assert.equal(preview.status, 200);
      const { data } = await preview.json() as { data: { preview_token: string } };
      const syncRes = await app.request(`/api/admin/v1/checkout-themes/${themeId}/sync`, {
        method: "POST",
        headers: auth.headers({ "content-type": "application/json" }),
        body: JSON.stringify({ revision: createdThemeBody.data.revision, preview_token: data.preview_token }),
      });
      assert.equal(syncRes.status, 200, await syncRes.clone().text());
      const syncBody = (await syncRes.json()) as { data: { synced_site_count: number } };
      assert.equal(syncBody.data.synced_site_count, 1);

      // 4. Create real order & inspect public buyer SSR + QR + theme-fallback asset!
      const order = f.orders.forSite("default").create(
        createOrderRequestSchema.parse({
          merchant_order_no: "THEME-HTTP-001",
          idempotency_key: "theme-http-001",
          amount_cents: 2990,
          product_name: "Pro 会员月卡",
        }),
      ).order;

      const checkoutHtmlRes = await app.request(`/checkout/${order.checkoutToken}`);
      assert.equal(checkoutHtmlRes.status, 200);
      assert.equal(checkoutHtmlRes.headers.get("x-frame-options"), "DENY");
      const checkoutCsp = checkoutHtmlRes.headers.get("content-security-policy") ?? "";
      assert.match(checkoutCsp, /frame-ancestors 'none'/);
      assert.match(checkoutCsp, /img-src 'self';/);
      const checkoutHtml = await checkoutHtmlRes.text();
      assert.ok(checkoutHtml.includes('class="dark"'));
      assert.ok(checkoutHtml.includes('name="perpay-default-theme" content="dark"'));
      assert.ok(checkoutHtml.includes('id="perpay-custom-theme"'));

      // Styled QR endpoint serves rounded + alipay SVG.
      const qrRes = await app.request(
        `/api/public/v1/checkouts/${order.checkoutToken}/qr.svg?d=rounded&b=alipay`,
      );
      assert.equal(qrRes.status, 200);
      const qrSvg = await qrRes.text();
      assert.match(qrSvg, /rx="/);
      assert.ok(qrSvg.includes("#1677ff"));

      // Public checkout asset endpoint resolves bound theme's banner cleanly.
      const pubAssetRes = await app.request(
        `/api/public/v1/checkouts/${order.checkoutToken}/assets/banner?v=${uploadedMeta.data.version}`,
      );
      assert.equal(pubAssetRes.status, 200);
      assert.equal(pubAssetRes.headers.get("content-type"), "image/png");
      assert.equal(pubAssetRes.headers.get("x-content-type-options"), "nosniff");
      assert.equal(pubAssetRes.headers.get("cross-origin-resource-policy"), "same-origin");
      assert.equal(pubAssetRes.headers.get("cache-control"), "private, max-age=300");
      assert.deepEqual(new Uint8Array(await pubAssetRes.arrayBuffer()), bannerPng);

      // Unversioned request gets no-store; missing asset gets 404.
      const unversionedRes = await app.request(
        `/api/public/v1/checkouts/${order.checkoutToken}/assets/banner`,
      );
      assert.equal(unversionedRes.status, 200);
      assert.equal(unversionedRes.headers.get("cache-control"), "no-store");

      const missingAssetRes = await app.request(
        `/api/public/v1/checkouts/${order.checkoutToken}/assets/background`,
      );
      assert.equal(missingAssetRes.status, 404);

      // 5. Demo read-only mode rejects mutations with 403 demo_read_only.
      const demoApp = createTestHttpApp(f, { checkoutThemes, demoMode: true });
      const demoAuth = await loginAdmin(demoApp);
      const demoCreate = await demoApp.request("/api/admin/v1/checkout-themes", {
        method: "POST",
        headers: demoAuth.headers({ "content-type": "application/json" }),
        body: JSON.stringify({
          name: "Demo Blocked",
          theme_config: DEFAULT_THEME_CONFIG,
        }),
      });
      assert.equal(demoCreate.status, 403);
      const demoErr = (await demoCreate.json()) as { error: { code: string } };
      assert.equal(demoErr.error.code, "demo_read_only");
    } finally {
      f.close();
    }
  });
});

describe("safe scoped custom CSS, calibrated QR foreground colors & Studio v2 tokens", () => {
  it("applies the strictest target to a selector list and counts emitted rules across media blocks", () => {
    const grouped = sanitizeCheckoutCustomCss(".card, [data-qr-image] { color: red; }");
    assert.equal(grouped.ok, false);
    const hidden = "[data-countdown], .card { opacity: 0; }";
    const rule = ".card { color: red; }";
    const media = `@media (min-width: 600px) { ${hidden}${rule} }`;
    const atLimit = rule.repeat(47) + media;
    const allowed = sanitizeCheckoutCustomCss(atLimit);
    assert.ok(allowed.ok);
    assert.equal(allowed.css.match(/color: red;/g)?.length, 48);
    assert.doesNotMatch(allowed.css, /opacity/);
    assert.deepEqual(sanitizeCheckoutCustomCss(atLimit + media), {
      ok: false,
      error: "自定义 CSS 规则数量不能超过 48 条。",
    });
  });

  it("sanitizes, scopes, and strictly rejects unsafe CSS exfiltration vectors", () => {
    const valid = sanitizeCheckoutCustomCss(`
      .checkout-card { border-width: 2px; box-shadow: 0 18px 40px -16px rgba(0,0,0,0.2); }
      .dark .checkout-card { --checkout-radius-card: 1.5rem; }
      @media (min-width: 768px) {
        [data-payable-amount] { letter-spacing: -0.04em; }
      }
    `);
    assert.equal(valid.ok, true);
    if (valid.ok) {
      assert.match(valid.css, /\[data-checkout-page\] \.checkout-card/);
      assert.match(valid.css, /\.dark \[data-checkout-page\] \.checkout-card/);
      assert.match(valid.css, /@media \(min-width: 768px\)/);
    }

    const forbiddenSamples = [
      `@import url("https://evil.example/a.css");`,
      `.checkout-card { background-image: url(https://evil.example/leak?x=1); }`,
      `.checkout-card { background-image: image-set("https://evil.example/a.png" 1x); }`,
      `@font-face { font-family: evil; src: url(https://evil.example/f.woff2); }`,
      `.checkout-card { color: \\75rl(https://evil.example); }`,
      `.checkout-card { width: expression(alert(1)); }`,
      `.checkout-card { background: data:image/png;base64,AAAA; }`,
      `.checkout-card { position: fixed; z-index: 99999; }`,
      `.checkout-card { /* unclosed comment`,
      `</style><script>alert(1)</script>`,
    ];
    for (const sample of forbiddenSamples) {
      const res = sanitizeCheckoutCustomCss(sample);
      assert.equal(res.ok, false, `Expected CSS to be rejected: ${sample}`);
    }

    const combined = buildCheckoutCustomThemeCss({
      brandColor: "#1677ff",
      brandSecondaryColor: "#0284c7",
      customCss: `.checkout-card { border-width: 2px; }`,
    });
    assert.match(combined, /--checkout-gradient-end:/);
    assert.match(combined, /\[data-checkout-page\] \.checkout-card \{ border-width: 2px; \}/);
  });

  it("keeps quoted separators and nested selectors inside a scoped rule", () => {
    const input = `
      .dark .checkout-page [data-label="x,y"], :is(.card, .note) {
        font-family: "A; B", sans-serif;
        color: var(--primary, rgb(1, 2, 3));
      }
    `;
    assert.deepEqual(sanitizeCheckoutCustomCss(input), {
      ok: true,
      css: '.dark [data-checkout-page] [data-label="x,y"], [data-checkout-page] :is(.card, .note) ' +
        '{ font-family: "A; B", sans-serif; color: var(--primary, rgb(1, 2, 3)); }',
    });
    for (const bad of [
      '.dark [data-checkout-page] /**/ ~ .note { color: red; }',
      '.note, [data-qr-trigger] { color: red; }',
      '.note, [data-payable-amount] { opacity: 0; }',
      '.note { color: [red; font-family: "]"; }',
    ]) {
      assert.equal(sanitizeCheckoutCustomCss(bad).ok, false, bad);
    }
  });

  it("calibrates custom QR foreground colors to >= 8:1 contrast and stays 100% jsQR-scannable", () => {
    const payload = "https://qr.alipay.com/fkx19283746501928374650";
    for (const rawColor of ["#003a8c", "#10b981", "#facc15", "#ff7eb6", "#0f172a"]) {
      const calibrated = calibrateQrForegroundColor(rawColor);
      assert.ok(
        contrastRatio(calibrated, "#ffffff") >= 8.0,
        `Expected ${rawColor} -> ${calibrated} to reach >= 8:1 contrast vs white`,
      );
      const svg = renderQrCodeSvg(payload, {
        dotStyle: "rounded",
        centerBadge: "alipay",
        fgColor: rawColor,
      });
      assert.ok(svg.includes(calibrated), `Expected SVG to contain calibrated color ${calibrated}`);
      const raster = rasterizeQrSvg(svg);
      const decodeQr = (
        typeof jsQR === "function" ? jsQR : jsQR.default
      ) as (
        rgba: Uint8ClampedArray,
        w: number,
        h: number,
      ) => { readonly data: string } | null;
      const decoded = decodeQr(raster.data, raster.width, raster.height);
      assert.equal(decoded?.data, payload, `Failed to decode QR with custom fgColor ${rawColor}`);
    }
  });

  it("round-trips new v2 layouts and customization tokens through JSON theme export & import", () => {
    const exported = exportCheckoutThemeJson(
      {
        ...DEFAULT_DISPLAY,
        checkout_desktop_layout: "showcase",
        checkout_brand_color: "#2563eb",
        checkout_brand_secondary_color: "#0284c7",
        checkout_surface_style: "mesh",
        checkout_card_width: "wide",
        checkout_density: "spacious",
        checkout_amount_emphasis: "hero",
        checkout_qr_fg_color: "#0f2d66",
        checkout_qr_size: "lg",
        checkout_banner_align: "center",
        checkout_custom_css: `.checkout-card { border-width: 2px; }`,
      },
      "沉浸展台 Pro",
    );
    const parsed = parseCheckoutThemeJson(exported);
    assert.equal(parsed.ok, true);
    if (parsed.ok) {
      assert.equal(parsed.config.checkout_desktop_layout, "showcase");
      assert.equal(parsed.config.checkout_brand_secondary_color, "#0284c7");
      assert.equal(parsed.config.checkout_surface_style, "mesh");
      assert.equal(parsed.config.checkout_card_width, "wide");
      assert.equal(parsed.config.checkout_density, "spacious");
      assert.equal(parsed.config.checkout_amount_emphasis, "hero");
      assert.equal(parsed.config.checkout_qr_fg_color, "#0f2d66");
      assert.equal(parsed.config.checkout_qr_size, "lg");
      assert.equal(parsed.config.checkout_banner_align, "center");
      assert.equal(parsed.config.checkout_custom_css, `.checkout-card { border-width: 2px; }`);
    }
  });

  it("blocks P0/P1/P2 CSS sandbox bypass vectors, enforces payment integrity locks, and allows legitimate child combinators", () => {
    // P0-1: Comment resurrection (//*1*/* producing literal /*) must be rejected.
    const commentResurrection = sanitizeCheckoutCustomCss(`
      //*1*/* .checkout-card { color: red; }
      .checkout-card { font-family: "*/; position: fixed; display: none !important;"; }
    `);
    assert.equal(commentResurrection.ok, false);

    // P0-2: Unclosed attribute quote inside @media must not escape [data-checkout-page].
    const mediaQuoteEscape = sanitizeCheckoutCustomCss(`
      @media (min-width: 768px) {
        .a[x="] { color: red; }
        .b, body, html, .c[y="] { background: black; }
      }
    `);
    assert.equal(mediaQuoteEscape.ok, false);

    // P1-1 & P2-2: Forbidden !important, payment/QR concealment, unsafe image functions, root sibling escapes, and rule/selector floods.
    const adversarialVectors = [
      `.checkout-card { color: red !important; }`,
      `[data-payable-amount] { opacity: 0; }`,
      `[data-payable-amount] { font-size: 0; }`,
      `[data-payable-amount]::after { color: red; }`,
      `[data-qr-image] { filter: invert(1); }`,
      `.checkout-qr-box { transform: scale(0); }`,
      `[data-checkout-amount] { visibility: hidden; }`,
      `.checkout-card { background-image: image("https://evil.test/a.png"); }`,
      `.checkout-card { background-image: src("https://evil.test/a.png"); }`,
      `.checkout-card { background-image: cross-fade(url(a), url(b)); }`,
      `.checkout-card { background-image: element(#secret); }`,
      `.checkout-page ~ body { background: black; }`,
      `[data-checkout-page] + div { opacity: 0; }`,
      `.a, .b, .c, .d, .e, .f, .g, .h, .i { color: red; }`,
      `@media (min-width: 768px) { ${Array.from({ length: 49 }, (_, i) => `.r${i} { opacity: 0.9; }`).join(" ")} }`,
    ];
    for (const css of adversarialVectors) {
      const res = sanitizeCheckoutCustomCss(css);
      assert.equal(res.ok, false, `Expected adversarial CSS to be rejected: ${css.slice(0, 80)}`);
    }

    // Legitimate child combinators and .dark .checkout-page scoping must work cleanly.
    const validChild = sanitizeCheckoutCustomCss(`
      .checkout-card > .checkout-summary { border-width: 2px; }
      .dark .checkout-page .checkout-card { box-shadow: 0 12px 30px rgba(0, 0, 0, 0.4); }
      @media (min-width: 768px) {
        .checkout-card { border-width: 2px; }
        .checkout-summary { padding: 1.5rem; }
      }
    `);
    assert.equal(validChild.ok, true);
    if (validChild.ok) {
      assert.match(validChild.css, /\[data-checkout-page\] \.checkout-card > \.checkout-summary/);
      assert.match(validChild.css, /\.dark \[data-checkout-page\] \.checkout-card/);
      assert.doesNotMatch(validChild.css, /\.dark \[data-checkout-page\] \.checkout-page/);
      // @media nested rules are newline-joined, never single-line mashed.
      assert.match(validChild.css, /@media \(min-width: 768px\) \{\n/);
    }

    // Payment integrity lock rules are appended after user CSS in buildCheckoutCustomThemeCss.
    const built = buildCheckoutCustomThemeCss({
      brandColor: "#1677ff",
      brandSecondaryColor: "#ffff00",
      customCss: `.checkout-card { border-width: 2px; }`,
    });
    assert.match(built, /\[data-payable-amount\]/);
    const legacy = sanitizeCheckoutCustomCss(`
      [data-countdown] { opacity: 0; font-weight: bold; }
      .checkout-adjustment-pill { font-size: 0; }
      [data-checkout-payment-instructions] { color: transparent; }
    `);
    assert.ok(legacy.ok);
    assert.match(legacy.css, /font-weight: bold/);
    assert.doesNotMatch(legacy.css, /opacity:|font-size:|transparent/);
    assert.match(built, /opacity: 1 !important;/);
    assert.match(built, /filter: none !important;/);
    // Bright yellow secondary color must be calibrated >= 4.5:1 against light/dark primaryForeground.
    const gradMatch = built.match(/--checkout-gradient-end: (#[0-9a-f]{6});/);
    assert.ok(gradMatch, "expected calibrated --checkout-gradient-end");
    const lightPalette = deriveBrandColorPalette("#1677ff");
    assert.ok(
      contrastRatio(gradMatch[1]!, lightPalette.light.primaryForeground) >= 4.5,
      `expected calibrated gradient end ${gradMatch[1]} to hit >= 4.5:1 vs ${lightPalette.light.primaryForeground}`,
    );

    // P2-3: Extreme pale colors calibrate to >= 8.0:1 QR foreground contrast.
    for (const extreme of ["#fefffa", "#ffffff", "#ffffe0", "#f8fafc"]) {
      const cal = calibrateQrForegroundColor(extreme);
      assert.ok(
        contrastRatio(cal, "#ffffff") >= 8.0,
        `Expected ${extreme} -> ${cal} to achieve >= 8.0:1 contrast vs white`,
      );
    }
  });

  it("validates short/missing asset ownerIds cleanly (404 not 500), clones inherited site assets, and cleans up site_defaults on theme delete", async () => {
    const f = await createSitePaymentFixture();
    try {
      const checkoutThemes = new CheckoutThemeStore(f.database);
      const app = createTestHttpApp(f, { checkoutThemes });
      const auth = await loginAdmin(app);

      // P1-2: 1-2 char site ownerId must return 404 (not HTTP 500 ZodError).
      const shortList = await app.request("/api/admin/v1/checkout-assets/site/a", {
        headers: { cookie: auth.cookieHeader },
      });
      assert.equal(shortList.status, 404);
      const shortGet = await app.request("/api/admin/v1/checkout-assets/site/ab/banner", {
        headers: { cookie: auth.cookieHeader },
      });
      assert.equal(shortGet.status, 404);
      const missingTheme = await app.request("/api/admin/v1/checkout-assets/theme/thm_missing", {
        headers: { cookie: auth.cookieHeader },
      });
      assert.equal(missingTheme.status, 404);

      // P2-6: clone_assets_from nonexistent owner fails with owner_not_found.
      assert.throws(
        () =>
          checkoutThemes.create(
            {
              name: "无效来源克隆",
              description: null,
              theme_config: DEFAULT_THEME_CONFIG,
              clone_assets_from: { owner_type: "site", owner_id: "nonexistent_site" },
            },
            { actorId: "admin" },
          ),
        (err: unknown) => err instanceof CheckoutThemeError && err.code === "asset_owner_not_found",
      );

      // Inherited theme asset cloning: site bound to themeA with banner on themeA -> cloning site into themeB copies banner!
      const bannerPng = makePng(640, 220, 0x44);
      const themeA = checkoutThemes.create(
        { name: "主题 A", description: null, theme_config: DEFAULT_THEME_CONFIG },
        { actorId: "admin" },
      );
      const uploadedA = checkoutThemes.upsertAsset("theme", themeA.theme_id, "banner", bannerPng, null, {
        actorId: "admin",
      });
      const site = f.sites.get("default")!;
      f.sites.update(
        "default",
        {
          revision: site.revision,
          configuration: {
            ...site.configuration,
            policy: {
              ...site.configuration.policy,
              display: {
                ...site.configuration.policy.display,
                checkout_theme_id: themeA.theme_id,
              },
            },
          },
        },
        { actorId: "admin" },
      );
      const themeB = checkoutThemes.create(
        {
          name: "主题 B",
          description: null,
          theme_config: DEFAULT_THEME_CONFIG,
          clone_assets_from: { owner_type: "site", owner_id: "default" },
        },
        { actorId: "admin" },
      );
      assert.equal(themeB.assets.banner_version, uploadedA.version);

      // P2-4: Deleting a theme also clears dangling site_defaults.policy.display.checkout_theme_id.
      const defaultsSnap = f.sites.defaults();
      f.sites.saveDefaults(
        {
          revision: defaultsSnap.revision,
          policy: {
            ...defaultsSnap.policy,
            display: {
              ...defaultsSnap.policy.display,
              checkout_theme_id: themeA.theme_id,
            },
          },
        },
        { actorId: "admin" },
      );
      assert.equal(f.sites.defaults().policy.display.checkout_theme_id, themeA.theme_id);

      checkoutThemes.delete(themeA.theme_id, { revision: themeA.revision }, { actorId: "admin" });
      assert.equal(f.sites.defaults().policy.display.checkout_theme_id, null);
      assert.equal(f.sites.get("default")?.configuration.policy.display.checkout_theme_id, null);
    } finally {
      f.close();
    }
  });
});
