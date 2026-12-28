import { checkoutFrontend } from "./checkout-frontend.ts";
import { readWebAsset, type WebAsset } from "./asset-response.ts";

const favicon = readWebAsset(new URL("../../../static/app/favicon.svg", import.meta.url));

export const WEB_ASSET_URLS = Object.freeze({
  defaultFavicon: `/assets/app/${favicon.digest.toString("hex")}/favicon.svg`,
  checkoutStylesheet: checkoutFrontend?.styles[0] ?? "",
  checkoutScript: checkoutFrontend?.script ?? "",
});

export const WEB_ASSET_PATHS = Object.freeze([
  WEB_ASSET_URLS.defaultFavicon,
  ...(checkoutFrontend?.assets.keys() ?? []),
]);

export function webAsset(path: string): WebAsset | null {
  if (path === WEB_ASSET_URLS.defaultFavicon) return favicon.asset;
  return checkoutFrontend?.assets.get(path) ?? null;
}
