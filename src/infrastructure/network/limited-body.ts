// SPDX-License-Identifier: MIT

/** Null means over the caller's byte limit. Do not retain an unbounded list of small chunks. */
export async function readLimitedBody(
  body: ReadableStream<Uint8Array>,
  limit: number,
  { signal, copyChunks }: { signal?: AbortSignal; copyChunks?: boolean } = {},
): Promise<Buffer | null> {
  const reader = body.getReader();
  const cancel = () => { void reader.cancel().catch(() => undefined); };
  if (signal?.aborted) cancel();
  else signal?.addEventListener("abort", cancel, { once: true });
  const chunks: Uint8Array[] = [];
  let pending = 0;
  let length = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal?.throwIfAborted();
      if (done) return Buffer.concat(chunks, length);
      if (!value.length) continue;
      length += value.byteLength;
      if (length > limit) {
        cancel();
        return null;
      }
      chunks.push(copyChunks ? Buffer.from(value) : value);
      pending += 1;
      if (pending === 512) {
        chunks.push(Buffer.concat(chunks.splice(-pending)));
        pending = 0;
      }
    }
  } finally {
    signal?.removeEventListener("abort", cancel);
    reader.releaseLock();
  }
}
