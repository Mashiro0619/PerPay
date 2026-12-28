import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import type { CheckoutInitial } from "../../shared/checkout-view.ts";
import { readWebAsset, type WebAsset } from "./asset-response.ts";

interface ManifestEntry {
  file: string;
  css?: string[];
  assets?: string[];
  imports?: string[];
  dynamicImports?: string[];
  isEntry?: boolean;
}
const require = createRequire(import.meta.url);
const root = new URL("../../../web-dist/checkout/", import.meta.url);
export function loadCheckoutFrontend() {
  let manifest: Record<string, ManifestEntry>;
  try {
    manifest = JSON.parse(
      readFileSync(new URL(".vite/manifest.json", root), "utf8"),
    ) as Record<string, ManifestEntry>;
  } catch (error) {
    if (error instanceof Error && "code" in error && error.code === "ENOENT")
      return null;
    throw error;
  }
  const entry = Object.values(manifest).find((item) => item.isEntry);
  if (!entry) throw new Error("checkout client manifest has no entry");
  const assets = new Map<string, WebAsset>();
  function add(file: string) {
    if (!/^assets\/[A-Za-z0-9._-]+\.(?:js|css|woff2)$/.test(file)) {
      throw new Error("unsafe checkout manifest path");
    }
    const url = "/assets/checkout/" + file;
    if (!assets.has(url)) assets.set(url, readWebAsset(new URL(file, root)).asset);
    return url;
  }
  const visited = new Set<string>();
  const styleSet = new Set<string>();
  function collect(item: ManifestEntry, includeStaticStyles: boolean) {
    if (visited.has(item.file)) return;
    visited.add(item.file);
    add(item.file);
    for (const css of item.css ?? []) {
      const url = add(css);
      if (includeStaticStyles) styleSet.add(url);
    }
    for (const asset of item.assets ?? []) add(asset);
    for (const id of item.imports ?? []) {
      const dependency = manifest[id];
      if (!dependency) throw new Error("checkout manifest dependency missing");
      collect(dependency, includeStaticStyles);
    }
    for (const id of item.dynamicImports ?? []) {
      const dependency = manifest[id];
      if (!dependency) throw new Error("checkout manifest dynamic dependency missing");
      collect(dependency, false);
    }
  }
  collect(entry, true);
  const theme = readWebAsset(new URL("theme.js", root));
  const themeUrl = `/assets/checkout/theme-${theme.digest.toString("hex").slice(0, 16)}.js`;
  assets.set(themeUrl, theme.asset);
  const rendererPath = fileURLToPath(new URL("../checkout-ssr/renderer.cjs", root));
  let renderer: ((initial: CheckoutInitial) => string) | undefined;
  return {
    assets,
    script: "/assets/checkout/" + entry.file,
    styles: [...styleSet],
    theme: themeUrl,
    themeInline: theme.bytes.toString("utf8").trim(),
    render(initial: CheckoutInitial) {
      renderer ??= (require(rendererPath) as {
        renderCheckout: (value: CheckoutInitial) => string;
      }).renderCheckout;
      return renderer(initial);
    },
  };
}
export const checkoutFrontend = loadCheckoutFrontend();
