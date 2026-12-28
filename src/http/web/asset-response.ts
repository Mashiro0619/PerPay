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

const CONTENT_TYPES = new Map([
  ["css", "text/css; charset=utf-8"],
  ["js", "text/javascript; charset=utf-8"],
  ["woff2", "font/woff2"],
  ["svg", "image/svg+xml"],
]);

// Callers choose the allowed paths. Keep the fingerprint, inline text and served
// representations tied to one read of each build artifact.
export function readWebAsset(file: URL) {
  const contentType = CONTENT_TYPES.get(file.pathname.slice(file.pathname.lastIndexOf(".") + 1));
  if (!contentType) throw new Error("unsupported web asset type");
  const bytes = readFileSync(file);
  const digest = createHash("sha256").update(bytes).digest();
  const asset = prepareWebAsset(file.pathname, {
    body: Uint8Array.from(bytes),
    contentType,
    etag: `"${digest.toString("base64url")}"`,
  });
  return { bytes, digest, asset: Object.freeze(asset) };
}

function compressed(body: Buffer<ArrayBuffer>, encoding: "br" | "gzip"): Representation {
  return { body, encoding, etag: '"' + createHash("sha256").update(body).digest("base64url") + '"' };
}

// Precompute only built scripts and styles, never HTML or a request-specific body.
export function prepareWebAsset(path: string, asset: WebAsset): WebAsset {
  if (!/\.(js|css)$/.test(path)) return asset;
  return {
    ...asset,
    compressed: {
      br: compressed(brotliCompressSync(asset.body, {
        params: { [constants.BROTLI_PARAM_QUALITY]: 5 },
      }), "br"),
      gzip: compressed(gzipSync(asset.body), "gzip"),
    },
  };
}

function selectWebAsset(asset: WebAsset, acceptEncoding?: string): Representation | null {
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

export function webAssetResponse(request: Request, asset: WebAsset, cacheControl: string): Response {
  const variant = selectWebAsset(asset, request.headers.get("accept-encoding") ?? undefined);
  const headers = new Headers({ vary: "Accept-Encoding" });
  if (!variant) return new Response(null, { status: 406, headers });
  headers.set("etag", variant.etag);
  headers.set("cache-control", cacheControl);
  if (variant.encoding) headers.set("content-encoding", variant.encoding);
  if (request.headers.get("if-none-match") === variant.etag) {
    return new Response(null, { status: 304, headers });
  }
  headers.set("content-type", asset.contentType);
  return new Response(variant.body, { headers });
}
