// SPDX-License-Identifier: MIT
import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { describe, it } from "node:test";
import {
  ApiSignatureError, createApiRequestNonce, signApiRequest, verifyApiRequestSignature,
  validateApiAuthenticationFormat, validateApiRequestTarget, type ApiRequestToSign,
} from "../src/security/api-signature.ts";

const timestamp = 1_790_000_000;
const now = new Date(timestamp * 1000 + 999);
const fixture: ApiRequestToSign = {
  clientId: "store-site", keyId: randomUUID(), timestamp: String(timestamp), nonce: createApiRequestNonce(),
  secret: "pp_api_" + randomBytes(32).toString("base64url"),
  method: "POST", target: "/api/v2/orders", body: Buffer.from('{"name":"订阅 ☕"}'),
};

describe("native request signatures", () => {
  it("signs the original path, query order, escapes, method, headers and exact body bytes", () => {
    const request = { ...fixture, method: "get", target: "/api/v2/orders?payment_status=%43ONFIRMED&limit=2" };
    const authentication = signApiRequest(request);
    const signed = { ...request, authentication, now };
    assert.equal(verifyApiRequestSignature({ ...signed, method: "GET" }).timestamp, timestamp);
    for (const patch of [
      { target: "/api/v2/orders?limit=2&payment_status=%43ONFIRMED" },
      { target: "/api/v2/orders?payment_status=CONFIRMED&limit=2" },
      { target: "/api/v2/orders" }, { method: "POST" }, { body: Buffer.alloc(0) },
      { body: Buffer.concat([request.body, Buffer.from(" ")]) },
      { secret: "pp_api_" + randomBytes(32).toString("base64url") },
    ]) assert.throws(() => verifyApiRequestSignature({ ...signed, ...patch }), { code: "INVALID_SIGNATURE" });
    for (const patch of [{ clientId: "other" }, { keyId: randomUUID() }, { nonce: randomUUID() },
      { timestamp: String(timestamp + 1) }]) {
      assert.throws(() => verifyApiRequestSignature({ ...signed, authentication: { ...authentication, ...patch } }),
        { code: "INVALID_SIGNATURE" });
    }
  });

  it("rejects ambiguous request targets and keeps encoded punctuation distinct", () => {
    for (const target of ["", "a", "//host", "/path?", "/path\\escape", "/path#part", "/../x", "/x/.%2E",
      "/%2f", "/%5C", "/%zz", "/?a=%", "/中文", "/含 空 格", "/\r\n", "/" + "a".repeat(8192)]) {
      assert.throws(() => validateApiRequestTarget(target), { code: "INVALID_TARGET" });
    }
    for (const target of ["/", "/x?q=A+B", "/a?x=%20", "/api/v2/orders?limit=%32", "/path/a.b"]) {
      assert.doesNotThrow(() => validateApiRequestTarget(target));
    }
  });

  it("accepts 16 to 64 safe nonce characters and enforces canonical lower-case signatures", () => {
    const auth = signApiRequest(fixture);
    assert.notEqual(createApiRequestNonce(), createApiRequestNonce());
    for (const nonce of ["a".repeat(16), "A_1.".repeat(16), randomUUID()]) {
      assert.doesNotThrow(() => signApiRequest({ ...fixture, nonce }));
    }
    for (const patch of [
      { nonce: "a".repeat(15) }, { nonce: "a".repeat(65) }, { nonce: "a".repeat(16) + "," },
      { clientId: "" }, { clientId: "a/b" }, { keyId: "not-a-uuid" },
      { timestamp: "01" }, { timestamp: "1e9" }, { timestamp: "-1" }, { timestamp: "1790000000000" },
      { signature: auth.signature.toUpperCase() }, { signature: auth.signature + "," + auth.signature },
      { signature: auth.signature.slice(3) }, { signature: "v1=" + auth.signature.slice(3) },
    ]) assert.throws(() => validateApiAuthenticationFormat({ ...auth, ...patch }, now), ApiSignatureError);
    for (const secret of ["", fixture.secret.slice(7), fixture.secret.replace("api","wh")]) {
      assert.throws(() => signApiRequest({ ...fixture, secret }), { code: "INVALID_SECRET" });
    }
    assert.throws(() => signApiRequest({ ...fixture, method: "PO\nST" }), { code: "INVALID_METHOD" });
  });

  it("accepts the complete final second and cannot widen the five-minute window", () => {
    for (const delta of [-301,-300,0,300,301]) {
      const input = { ...fixture, timestamp: String(timestamp + delta) };
      const verify = () => verifyApiRequestSignature({ ...input, authentication: signApiRequest(input), now });
      if (Math.abs(delta) <= 300) assert.doesNotThrow(verify);
      else assert.throws(verify, { code: "TIMESTAMP_OUT_OF_RANGE" });
    }
    const auth = signApiRequest(fixture);
    for (const skew of [-1,0.5,301,Infinity,NaN]) {
      assert.throws(() => validateApiAuthenticationFormat(auth, now, skew), { code: "INVALID_VERIFICATION_CLOCK" });
    }
    assert.throws(() => validateApiAuthenticationFormat(auth, new Date(NaN)), { code: "INVALID_VERIFICATION_CLOCK" });
  });
});
