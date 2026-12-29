// SPDX-License-Identifier: MIT
import { Dispatcher } from "urllib";

import { AlipayProviderError, classifyHttpResponse, type AlipayProviderErrorOptions } from "./errors.ts";
import { validateRawResponse } from "./provider.ts";
import { normalizeV3Headers } from "./headers.ts";
import {
  ACCOUNT_LOG_QUERY_PATH,
  type RawV3Response,
  type V3HeaderValue,
  type SignedV3Request,
  type V3Transport,
} from "./types.ts";

const GATEWAY_ORIGIN = "https://openapi.alipay.com";

export interface SdkTransportDispatcherOptions {
  readonly transport: V3Transport;
  readonly signal?: AbortSignal | undefined;
  readonly timeoutMilliseconds: number;
  readonly requestId: string;
  readonly expectedAlipayCertSn?: string | undefined;
}

type LegacyDispatchHandler = Required<Pick<Dispatcher.DispatchHandler,
  "onConnect" | "onHeaders" | "onData" | "onComplete" | "onError"
>>;

/** A single SDK call owns this dispatcher and its original response evidence. */
export class SdkTransportDispatcher extends Dispatcher {
  readonly #options: SdkTransportDispatcherOptions;
  readonly #abort = new AbortController();
  readonly #signal: AbortSignal;
  #signedRequest: SignedV3Request | null = null;
  #response: RawV3Response | null = null;
  #failure: unknown = null;
  #started = false;
  #closed = false;
  #operation: Promise<void> = Promise.resolve();

  constructor(options: SdkTransportDispatcherOptions) {
    super();
    this.#options = { ...options };
    this.#signal = options.signal
      ? AbortSignal.any([options.signal, this.#abort.signal])
      : this.#abort.signal;
  }

  get signedRequest(): SignedV3Request | null { return this.#signedRequest; }
  get response(): RawV3Response | null { return this.#response; }
  get failure(): unknown { return this.#failure; }

  // Response headers have already been normalized and checked for duplicate names.
  get traceId(): string {
    return unique(this.#response?.headers["alipay-trace-id"]) ?? this.#options.requestId;
  }

  error(reason: keyof typeof responseErrors | AlipayProviderError): AlipayProviderError {
    const response = this.#response;
    const failure: AlipayProviderErrorOptions | AlipayProviderError =
      typeof reason === "string" ? responseErrors[reason] : reason;
    if (failure instanceof AlipayProviderError && failure.rawBody !== null) return failure;
    if (!response) return failure instanceof AlipayProviderError ? failure : new AlipayProviderError(failure);

    return new AlipayProviderError({
      kind: failure.kind,
      code: failure.code,
      message: failure.message,
      signatureVerified: failure.signatureVerified,
      status: failure.status ?? response.status,
      traceId: failure.traceId ?? this.traceId,
      retryAfterSeconds: failure.retryAfterSeconds ?? undefined,
      ...(failure.validationReason ? { validationReason: failure.validationReason } : {}),
      responseHeaders: response.headers,
      rawBody: Buffer.from(response.body).toString("utf8"),
    });
  }

  override dispatch(options: Dispatcher.DispatchOptions, handler: Dispatcher.DispatchHandler): boolean {
    requireLegacyHandler(handler);
    if (this.#started || this.#closed) {
      const error = configurationError("SDK dispatcher accepts exactly one request");
      this.#failure ??= error;
      queueMicrotask(() => handler.onError(error));
      return false;
    }
    this.#started = true;
    this.#operation = this.#run(options, handler).catch((error: unknown) => {
      this.#failure = error;
      // urllib mutates the error it receives. Retain the transport evidence separately.
      handler.onError(new Error("SDK transport request failed", { cause: error }));
    });
    return true;
  }

  async #run(options: Dispatcher.DispatchOptions, handler: LegacyDispatchHandler): Promise<void> {
    const { requestId, transport, timeoutMilliseconds, expectedAlipayCertSn } = this.#options;
    this.#signedRequest = prepareRequest(options, requestId);
    handler.onConnect(reason => this.#abort.abort(reason ?? cancellationError()));
    const response = validateRawResponse(await transport.request(this.#signedRequest, {
      timeoutMilliseconds, signal: this.#signal,
    }));
    // Keep the original bytes even if the SDK rejects the response or the caller cancels.
    this.#response = response;
    const { headers } = response;
    if (response.status < 200 || response.status >= 300) {
      throw classifyHttpResponse(response, this.traceId);
    }
    if (headers["content-encoding"] !== undefined && unique(headers["content-encoding"]) !== "identity") {
      throw this.error("unsupportedEncoding");
    }
    for (const name of ["alipay-timestamp", "alipay-nonce", "alipay-signature"]) {
      if (!unique(headers[name])) throw this.error("missingSignature");
    }
    if (expectedAlipayCertSn !== undefined && unique(headers["alipay-sn"]) !== expectedAlipayCertSn) {
      throw this.error("certificateMismatch");
    }
    this.#throwIfAborted();

    const rawHeaders: Buffer[] = [];
    for (const [name, values] of Object.entries(response.headers)) {
      for (const value of typeof values === "string" ? [values] : values) {
        rawHeaders.push(Buffer.from(name, "latin1"), Buffer.from(value, "latin1"));
      }
    }

    let resumed = false;
    let resumeWaiter: (() => void) | null = null;
    const resume = (): void => {
      resumed = true;
      resumeWaiter?.();
    };
    const waitForResume = async (accepted: boolean | void): Promise<void> => {
      this.#throwIfAborted();
      if (accepted !== false || resumed) return;
      await new Promise<void>((resolve, reject) => {
        const finish = (error?: Error): void => {
          this.#signal.removeEventListener("abort", onAbort);
          resumeWaiter = null;
          if (error) reject(error);
          else resolve();
        };
        const onAbort = (): void => finish(cancellationError());
        resumeWaiter = () => finish();
        this.#signal.addEventListener("abort", onAbort, { once: true });
        if (this.#signal.aborted) onAbort();
      });
    };

    await waitForResume(handler.onHeaders(response.status, rawHeaders, resume, ""));
    const body = Buffer.from(response.body);
    if (body.length > 0) {
      resumed = false;
      await waitForResume(handler.onData(body));
    }
    this.#throwIfAborted();
    handler.onComplete([]);
  }

  #throwIfAborted(): void {
    if (this.#signal.aborted) throw cancellationError();
  }

  override close(): Promise<void>;
  override close(callback: () => void): void;
  override close(callback?: (error?: Error | null) => void): Promise<void> | void {
    this.#closed = true;
    if (callback) {
      void this.#operation.then(() => callback(null), callback);
      return;
    }
    return this.#operation;
  }

  override destroy(): Promise<void>;
  override destroy(error: Error | null): Promise<void>;
  override destroy(callback: () => void): void;
  override destroy(error: Error | null, callback: () => void): void;
  override destroy(error?: Error | null | (() => void), callback?: () => void): Promise<void> | void {
    if (typeof error === "function") {
      callback = error;
      error = undefined;
    }
    this.#abort.abort(error ?? cancellationError());
    return callback ? this.close(callback) : this.close();
  }
}

function requireLegacyHandler(handler: Dispatcher.DispatchHandler): asserts handler is LegacyDispatchHandler {
  // urllib 4 / undici 7 use these documented callbacks for request().
  if (typeof handler.onConnect !== "function" || typeof handler.onHeaders !== "function" ||
      typeof handler.onData !== "function" || typeof handler.onComplete !== "function" ||
      typeof handler.onError !== "function") {
    throw configurationError("SDK dispatcher requires the urllib request handler");
  }
}

function prepareRequest(options: Dispatcher.DispatchOptions, requestId: string): SignedV3Request {
  let origin: URL;
  try {
    if (options.origin === undefined) throw new TypeError("Missing origin");
    origin = new URL(options.origin);
  } catch {
    throw configurationError("SDK request origin is invalid");
  }
  if (origin.origin !== GATEWAY_ORIGIN || origin.pathname !== "/" ||
      origin.search || origin.hash || origin.username || origin.password) {
    throw configurationError("SDK request must use the official production gateway");
  }
  const body = options.body;
  const emptyBody = body == null || body === "" || (body instanceof Uint8Array && body.byteLength === 0);
  if (options.method !== "GET" || !emptyBody) {
    throw configurationError("SDK account-log request must be GET with an empty body");
  }
  if (options.path.split("?")[0] !== ACCOUNT_LOG_QUERY_PATH ||
      /[\u0000-\u0020\u007f#]/.test(options.path) || options.query != null) {
    throw configurationError("SDK account-log path must already contain its signed query");
  }
  const headers = { ...normalizeV3Headers(options.headers, { allowArrays: false }) };
  if (!requestId || headers["alipay-request-id"] !== requestId) {
    throw configurationError("SDK request ID must match the call context");
  }
  if (headers.host !== undefined) {
    if (headers.host !== "openapi.alipay.com") throw configurationError("SDK request host does not match the gateway");
    delete headers.host;
  }
  if (headers["content-length"] !== undefined) {
    if (headers["content-length"] !== "0") throw configurationError("SDK GET request has a nonzero content length");
    delete headers["content-length"];
  }
  // NodeV3Transport recreates the validated Host and Content-Length values.
  return Object.freeze({
    method: "GET",
    path: options.path,
    body: "",
    headers: Object.freeze(headers),
    requestId,
  });
}

function unique(value: V3HeaderValue | undefined): string | null {
  if (typeof value === "string") return value;
  return value?.length === 1 ? value[0] ?? null : null;
}

const responseErrors = {
  missingSignature: {
    kind: "signature_invalid",
    code: "response_signature_missing",
    message: "provider response is missing a unique signature header",
    signatureVerified: false,
  },
  invalidSignature: {
    kind: "signature_invalid",
    code: "response_signature_invalid",
    message: "provider response signature verification failed",
    signatureVerified: false,
  },
  certificateMismatch: {
    kind: "signature_invalid",
    code: "response_certificate_mismatch",
    message: "provider response certificate did not match the configured certificate",
    signatureVerified: false,
  },
  invalidJson: {
    kind: "invalid_response",
    code: "response_invalid_json",
    message: "provider returned invalid JSON",
    signatureVerified: true,
  },
  unsupportedEncoding: {
    kind: "invalid_response",
    code: "response_invalid_shape",
    message: "provider response uses an unsupported content encoding",
  },
  unexpected: {
    kind: "invalid_response",
    code: "response_invalid_shape",
    message: "provider SDK returned an unexpected failure",
  },
  noResponse: {
    kind: "invalid_response",
    code: "response_invalid_shape",
    message: "provider SDK completed without response evidence",
  },
} satisfies Record<string, AlipayProviderErrorOptions>;

function configurationError(message: string): AlipayProviderError {
  return new AlipayProviderError({ kind: "configuration", code: "configuration_invalid", message });
}

function cancellationError(): AlipayProviderError {
  return new AlipayProviderError({ kind: "cancelled", code: "transport_cancelled", message: "SDK request was cancelled" });
}
