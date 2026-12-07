/** Trigger a client-side download from a Blob without navigating away. */
export function triggerBlobDownload(blob: Blob, filename: string): void {
  const safeName = filename.replace(/[\\/:*?"<>|\u0000-\u001f]+/g, "_").trim() || "download";
  const url = URL.createObjectURL(blob);
  const anchor = document.createElement("a");
  anchor.href = url;
  anchor.download = safeName;
  anchor.rel = "noopener";
  document.body.append(anchor);
  anchor.click();
  anchor.remove();
  window.setTimeout(() => URL.revokeObjectURL(url), 10_000);
}
