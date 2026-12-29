// SPDX-License-Identifier: MIT

/** Own each chunk as it arrives, retaining at most the caller's byte limit. */
export class ResponseBody {
  readonly #limit: number;
  #bytes: Buffer<ArrayBuffer> | undefined;
  #length = 0;

  constructor(limit: number) {
    this.#limit = limit;
  }

  /** False signals overflow. The accepted prefix is still available as evidence. */
  append(data: Uint8Array | string): boolean {
    const chunk = typeof data === "string" ? Buffer.from(data) : data;
    if (chunk.byteLength === 0) return true;
    const remaining = this.#limit - this.#length;
    if (remaining <= 0) return false;
    const fits = chunk.byteLength <= remaining;
    const part = fits ? chunk : chunk.subarray(0, remaining);
    const length = this.#length + part.byteLength;

    if (this.#bytes) {
      if (length > this.#bytes.length) this.#grow(this.#bytes, length);
      this.#bytes.set(part, this.#length);
    } else {
      this.#bytes = Buffer.from(part);
    }
    this.#length = length;
    return fits;
  }

  #grow(current: Buffer<ArrayBuffer>, length: number): void {
    const capacity = Math.min(this.#limit, Math.max(length, current.length * 2, 256));
    if (current.buffer.resizable) {
      current.buffer.resize(capacity);
      return;
    }
    // A whole-buffer view tracks subsequent resizes, so large responses grow in place.
    const bytes = capacity > 16 * 1024
      ? Buffer.from(new ArrayBuffer(capacity, { maxByteLength: this.#limit }))
      : Buffer.alloc(capacity);
    bytes.set(current);
    this.#bytes = bytes;
  }

  take(): Buffer {
    const body = this.#bytes;
    if (!body) return Buffer.alloc(0);
    const bytes = this.#length === body.length ? body : body.subarray(0, this.#length);
    this.#bytes = undefined;
    this.#length = 0;
    return bytes;
  }
}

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
