// SPDX-License-Identifier: MIT
import { randomUUID } from "node:crypto";
import {
  AlipayRequestError,
  AlipaySdk,
  type AlipayCURLOptions,
  type AlipaySdkConfig,
} from "alipay-sdk";

import { parseStrictJsonDocument } from "../../http/strict-json.ts";
import { AlipayProviderError, classifyTransportError } from "./errors.ts";
import { NodeV3Transport } from "./node-transport.ts";
import { parseAccountLogPage, validatePageRequest } from "./provider.ts";
import { SdkTransportDispatcher } from "./sdk-dispatcher.ts";
import {
  ACCOUNT_LOG_QUERY_PATH,
  DEFAULT_ACCOUNT_LOG_PAGE_SIZE,
  DEFAULT_PROVIDER_TIMEOUT_MILLISECONDS,
  MAX_ACCOUNT_LOG_PAGE_SIZE,
  type AccountLogPage,
  type AccountLogPageRequest,
  type AlipayLedgerProviderOptions,
  type LedgerProvider,
  type V3Transport,
} from "./types.ts";
import { parseV3Keys } from "./v3.ts";

export interface SdkAlipayLedgerProviderOptions extends Omit<
  AlipayLedgerProviderOptions,
  "clock" | "nonceFactory" | "endpointPath" | "transport"
> {
  readonly transport?: V3Transport | undefined;
}

/** The SDK owns V3 signatures; the transport and ledger evidence retain their existing boundaries. */
export class SdkAlipayLedgerProvider implements LedgerProvider {
  readonly #sdk: AlipaySdk;
  readonly #transport: V3Transport;
  readonly #timeoutMilliseconds: number;
  readonly #pageSize: number;
  readonly #expectedAlipayCertSn: string | undefined;

  constructor(options: SdkAlipayLedgerProviderOptions) {
    validateAuthPart(options.appId, "appId");
    const { privateKey, publicKey } = parseV3Keys(options.privateKey, options.alipayPublicKey);
    const timeoutMilliseconds = options.timeoutMilliseconds ?? DEFAULT_PROVIDER_TIMEOUT_MILLISECONDS;
    if (!Number.isSafeInteger(timeoutMilliseconds) || timeoutMilliseconds < 1 || timeoutMilliseconds > 120_000) {
      throw configurationError("timeoutMilliseconds must be between 1 and 120000");
    }
    const pageSize = options.pageSize ?? DEFAULT_ACCOUNT_LOG_PAGE_SIZE;
    if (!Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > MAX_ACCOUNT_LOG_PAGE_SIZE) {
      throw configurationError(`pageSize must be between 1 and ${MAX_ACCOUNT_LOG_PAGE_SIZE}`);
    }
    const transport = options.transport ?? new NodeV3Transport();
    if (typeof transport.request !== "function") {
      throw configurationError("transport must provide a request function");
    }

    const sdkConfig: AlipaySdkConfig = {
      appId: options.appId,
      privateKey: privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
      alipayPublicKey: publicKey.export({ format: "pem", type: "spki" }).toString(),
      keyType: "PKCS8",
      timeout: timeoutMilliseconds,
    };
    if (options.appCertSn !== undefined) {
      validateAuthPart(options.appCertSn, "appCertSn");
      sdkConfig.appCertSn = options.appCertSn;
    }
    if (options.alipayRootCertSn !== undefined) {
      validateAuthPart(options.alipayRootCertSn, "alipayRootCertSn");
      sdkConfig.alipayRootCertSn = options.alipayRootCertSn;
    }
    if (options.expectedAlipayCertSn !== undefined) {
      validateAuthPart(options.expectedAlipayCertSn, "expectedAlipayCertSn");
      sdkConfig.alipayCertSn = options.expectedAlipayCertSn;
    }
    this.#sdk = new AlipaySdk(sdkConfig);
    this.#transport = transport;
    this.#timeoutMilliseconds = timeoutMilliseconds;
    this.#pageSize = pageSize;
    this.#expectedAlipayCertSn = options.expectedAlipayCertSn;
  }

  async queryPage(input: AccountLogPageRequest): Promise<AccountLogPage> {
    validatePageRequest(input, this.#pageSize);
    const requestId = input.requestId ?? randomUUID();
    const dispatcher = new SdkTransportDispatcher({
      transport: this.#transport,
      requestId,
      signal: input.signal,
      timeoutMilliseconds: this.#timeoutMilliseconds,
      expectedAlipayCertSn: this.#expectedAlipayCertSn,
    });

    try {
      await this.#sdk.curl<unknown>("GET", ACCOUNT_LOG_QUERY_PATH, {
        requestId,
        requestTimeout: this.#timeoutMilliseconds,
        query: {
          end_time: input.endTime,
          page_no: input.pageNo,
          page_size: input.pageSize,
          start_time: input.startTime,
        },
        // SDK 4.14 types agent as ProxyAgent, but passes it to urllib's Dispatcher API.
        // This adapter implements that API and has no proxy-specific dependency.
        agent: dispatcher as unknown as NonNullable<AlipayCURLOptions["agent"]>,
      });
    } catch (error) {
      if (dispatcher.failure !== null) {
        throw dispatcher.error(classifyTransportError(dispatcher.failure));
      }
      if (dispatcher.response && error instanceof AlipayRequestError) {
        if (error.code === "response-signature-verify-error") throw dispatcher.error("invalidSignature");
        if (error.code === "response-alipay-sn-verify-error") throw dispatcher.error("certificateMismatch");
      }
      // curl parses JSON only after its response signature verification succeeds.
      if (dispatcher.response && error instanceof SyntaxError) throw dispatcher.error("invalidJson");
      throw dispatcher.error("unexpected");
    }

    const response = dispatcher.response;
    if (!response) throw dispatcher.error("noResponse");
    let document: ReturnType<typeof parseStrictJsonDocument>;
    try {
      document = parseStrictJsonDocument(response.body);
    } catch {
      throw dispatcher.error("invalidJson");
    }
    return parseAccountLogPage(document.value, input, {
      status: response.status,
      headers: response.headers,
      body: document.text,
      traceId: dispatcher.traceId,
      signatureVerified: true,
    });
  }
}

function validateAuthPart(value: string, name: string): void {
  if (typeof value !== "string" || value.length === 0 || /[\u0000-\u0020\u007f,]/.test(value)) {
    throw configurationError(`${name} must be non-empty and contain no whitespace, control characters, or commas`);
  }
}

function configurationError(message: string): AlipayProviderError {
  return new AlipayProviderError({ kind: "configuration", code: "configuration_invalid", message });
}
