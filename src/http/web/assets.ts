import { checkoutFrontend } from "./checkout-frontend.ts";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { brotliCompressSync, constants, gzipSync } from "node:zlib";
import { parseAccept } from "hono/utils/accept";

interface Representation {
  readonly body: string | Uint8Array<ArrayBuffer>;
  readonly etag: string;
  readonly encoding?: "br" | "gzip";
}

export interface WebAsset extends Representation {
  readonly contentType: string;
  readonly compressed?: Readonly<Record<"br" | "gzip", Representation>>;
}

interface AssetSource {
  readonly bytes: Buffer;
  readonly contentType: string;
  readonly fileName: string;
}

function staticAsset(fileName: string, contentType: string): AssetSource {
  return {
    bytes: readFileSync(
      new URL(`../../../static/app/${fileName}`, import.meta.url),
    ),
    contentType,
    fileName,
  };
}

const sources = Object.freeze({
  defaultFavicon: staticAsset("favicon.svg", "image/svg+xml"),
});

function contentAddress(source: AssetSource): string {
  const digest = createHash("sha256").update(source.bytes).digest("hex");
  return `/assets/app/${digest}/${source.fileName}`;
}

export const WEB_ASSET_URLS = Object.freeze({
  defaultFavicon: contentAddress(sources.defaultFavicon),
  checkoutStylesheet: checkoutFrontend?.styles[0] ?? "",
  checkoutScript: checkoutFrontend?.script ?? "",
});

const assets = new Map<string, WebAsset>(
  (Object.keys(sources) as Array<keyof typeof sources>).map((key) => {
    const source = sources[key];
    const digest = createHash("sha256")
      .update(source.bytes)
      .digest("base64url");
    return [
      WEB_ASSET_URLS[key],
      Object.freeze({
        body: source.contentType.startsWith("text/")
          ? source.bytes.toString("utf8")
          : Uint8Array.from(source.bytes),
        contentType: source.contentType,
        etag: `"${digest}"`,
      }),
    ];
  }),
);

function compressed(body: Buffer<ArrayBuffer>, encoding: "br" | "gzip"): Representation {
  return { body, encoding, etag: '"' + createHash("sha256").update(body).digest("base64url") + '"' };
}

// Prepare immutable checkout code once at startup, never on the payment request path.
for (const [path, asset] of checkoutFrontend?.assets ?? []) {
  if (!/\.(js|css)$/.test(path)) {
    assets.set(path, asset);
    continue;
  }
  assets.set(path, {
    ...asset,
    compressed: {
      br: compressed(brotliCompressSync(asset.body, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
      }), "br"),
      gzip: compressed(gzipSync(asset.body), "gzip"),
    },
  });
}

export function selectWebAsset(asset: WebAsset, acceptEncoding?: string): Representation | null {
  if (!acceptEncoding) return asset;
  const entries = parseAccept(acceptEncoding);
  const quality = (name: string) => entries.find(({ type }) => type.toLowerCase() === name)?.q;
  const wildcard = quality("*");
  const identity = quality("identity");
  const br = asset.compressed ? (quality("br") ?? wildcard ?? 0) : 0;
  const gzip = asset.compressed ? (quality("gzip") ?? wildcard ?? 0) : 0;
  if (asset.compressed && Math.max(br, gzip) > 0 && Math.max(br, gzip) >= (identity ?? 0)) {
    return br >= gzip ? asset.compressed.br : asset.compressed.gzip;
  }
  return identity === 0 || (identity === undefined && wildcard === 0) ? null : asset;
}

export const WEB_ASSET_PATHS = Object.freeze([...assets.keys()]);

export function webAsset(path: string): WebAsset | null {
  return assets.get(path) ?? null;
}
