export const DEFAULT_SYSTEM_NAME = "PerPay";
export const SYSTEM_NAME_MARKER = "__PERPAY_SYSTEM_NAME__";

export function escapeHtml(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

export { escapeHtml as escapeSystemName };
