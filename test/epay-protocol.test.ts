import assert from "node:assert/strict";
import { createHash, generateKeyPairSync } from "node:crypto";
import { test } from "node:test";
import {
  appendEpayParameters, assertEpayTimestamp, buildEpayCallbackUrl, buildEpayNotification, epayMoneyToCents,
  epaySigningContent, isEpaySuccessAck, moneyFromCents, parseEpayParameters,
  signEpayV1, signEpayV2, truncateEpayName, verifyEpayV1, verifyEpayV2,
} from "../src/epay/protocol.ts";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const now = 1_793_981_234_000;

test("form decoding preserves signed values and rejects ambiguous encodings and parameter sources", () => {
  const fields = parseEpayParameters("name=%E4%B8%AD%E6%96%87+%2B%3D%2526&zero=0", "empty=");
  assert.equal(fields.name, "中文 +=%26");
  assert.equal(fields.zero, "0");
  assert.equal(fields.empty, "");
  for (const query of ["pid=1&pid=2", "x%5B%5D=1", "x=a%26b", "x=%FF", "x=%xx", "a%3Db=x"]) {
    assert.throws(() => parseEpayParameters(query));
  }
  assert.throws(() => parseEpayParameters("pid=1", "pid=1"));
  assert.throws(() => parseEpayParameters("", new Uint8Array([0xff])));
});

test("V1 and V2 keep their PHP SDK empty-value rules and preserve zero", () => {
  const fields = { name: "中文 +=%26", zero: "0", blank: " ", empty: "", nullable: null, data: [{ code: 0 }] };
  assert.equal(epaySigningContent(fields, "epay_v1"), "blank= &name=中文 +=%26&zero=0");
  assert.equal(epaySigningContent(fields), "name=中文 +=%26&zero=0");
  const expected = createHash("md5").update("blank= &name=中文 +=%26&zero=0secret").digest("hex");
  assert.equal(signEpayV1(fields, "secret"), expected);
  assert.equal(verifyEpayV1({ ...fields, sign: expected, sign_type: "MD5" }, "secret"), true);
  assert.equal(verifyEpayV1({ ...fields, zero: "1", sign: expected }, "secret"), false);
});

test("UTF-8 errors in a callback or form do not affect the next message", () => {
  const truncated = Uint8Array.of(0xe4, 0xb8);
  assert.equal(isEpaySuccessAck(200, truncated), false);
  assert.equal(parseEpayParameters("", Buffer.from("\uFEFFname=测试")).name, "测试");
  assert.throws(() => parseEpayParameters("", truncated));
  assert.equal(isEpaySuccessAck(200, Buffer.from("\uFEFFsuccess")), true);
});

test("EasyPay sorts signed names by UTF-8 bytes including supplementary characters", () => {
  const fields = { "\u{10000}": "a", "\uE000": "b", "中文": "c", "10": "d", "2": "e" };
  for (const version of ["epay_v1", "epay_v2"] as const) {
    assert.equal(epaySigningContent(fields, version), "10=d&2=e&中文=c&\uE000=b&\u{10000}=a");
  }
});

test("V2 signs scalar response fields including code zero while excluding list arrays", () => {
  const fields = { code: 0, msg: "success", data: [{ money: "1.00" }], timestamp: String(now / 1000) };
  const signature = signEpayV2(fields, keys.privateKey);
  assert.equal(verifyEpayV2({ ...fields, sign: signature, sign_type: "RSA" }, keys.publicKey), true);
  assert.equal(verifyEpayV2({ ...fields, data: [], sign: signature }, keys.publicKey), true);
  assert.equal(verifyEpayV2({ ...fields, code: 1, sign: signature }, keys.publicKey), false);
  const privateBase64 = keys.privateKey.export({ format: "der", type: "pkcs8" }).toString("base64");
  const publicBase64 = keys.publicKey.export({ format: "der", type: "spki" }).toString("base64");
  assert.equal(verifyEpayV2({ ...fields, sign: signEpayV2(fields, privateBase64) }, publicBase64), true);
});

test("V2 timestamp tolerance includes both exact 300-second boundaries", () => {
  for (const offset of [-300, 0, 300]) assertEpayTimestamp({ timestamp: String(now / 1000 + offset) }, now);
  for (const offset of [-301, 301]) assert.throws(() => assertEpayTimestamp({ timestamp: String(now / 1000 + offset) }, now));
  assert.throws(() => assertEpayTimestamp({ timestamp: String(now) }, now));
});

test("money parsing is exact and truncation keeps complete UTF-8 characters", () => {
  assert.equal(epayMoneyToCents("10.03"), 1003);
  assert.equal(epayMoneyToCents("10.0"), 1000);
  for (const value of ["0", "1.001", "1e2", "-1", "NaN", " 1.00", "1.", "01.00"]) assert.throws(() => epayMoneyToCents(value));
  assert.equal(moneyFromCents(1003), "10.03");
  const name = truncateEpayName("中".repeat(43));
  assert.equal(name, "中".repeat(42));
  assert.equal(Buffer.byteLength(name), 126);
});

test("notification and browser return carry original price and refresh V2 signatures on retries", () => {
  const order = { pid: "1001", tradeNo: "202611070001", outTradeNo: "SHOP-1", name: "商品", moneyCents: 1000, param: "0" };
  const first = buildEpayNotification(order, "epay_v2", keys.privateKey, now);
  const retry = buildEpayNotification(order, "epay_v2", keys.privateKey, now + 1000);
  assert.equal(first.money, "10.00");
  assert.notEqual(first.sign, retry.sign);
  assert.equal(verifyEpayV2(retry, keys.publicKey), true);
  assert.equal(new URL(appendEpayParameters("https://shop.example/return?source=demo", first)).searchParams.get("source"), "demo");
  assert.throws(() => appendEpayParameters("https://shop.example/return?money=9.00", first));
  const callback = buildEpayCallbackUrl("https://shop.example/return?source=demo%2B%3D%2526", order, "epay_v2", keys.privateKey, now);
  const delivered = parseEpayParameters(new URL(callback).search);
  assert.equal(delivered.source, "demo+=%26");
  assert.equal(verifyEpayV2(delivered, keys.publicKey), true);
  assert.throws(() => buildEpayCallbackUrl("https://shop.example/return?source=a&source=b", order, "epay_v2", keys.privateKey, now));
  for (const status of [200, 201, 204, 299]) assert.equal(isEpaySuccessAck(status, " success\n"), true);
  for (const body of ["SUCCESS", "successx", "{\"success\":true}"]) assert.equal(isEpaySuccessAck(200, body), false);
  assert.equal(isEpaySuccessAck(302, "success"), false);
});

test("callback URL admission rejects PHP-renamed parameter names before signing", () => {
  const order = { pid: "1001", tradeNo: "202611070001", outTradeNo: "SHOP-1", name: "商品", moneyCents: 1000 };
  for (const path of ["notify", "return"]) {
    for (const name of ["tracking.id", "tracking%2Eid", "tracking%2eid", ".tracking", "tracking."]) {
      const target = `https://shop.example/${path}?${name}=123`;
      assert.throws(() => appendEpayParameters(target, {}), { code: "invalid_return_url" });
      for (const protocol of ["epay_v1", "epay_v2"] as const) {
        assert.throws(() => buildEpayCallbackUrl(target, order, protocol, protocol === "epay_v1" ? "secret" : keys.privateKey, now),
          { code: "invalid_return_url" });
      }
    }
    for (const name of ["tracking+id", "tracking%20id", "tracking%00id", "tracking%5Bid%5D"]) {
      assert.throws(() => appendEpayParameters(`https://shop.example/${path}?${name}=123`, {}));
    }
  }
});

test("callback signatures retain supported static names and decode percent escapes once", () => {
  const order = { pid: "1001", tradeNo: "202611070001", outTradeNo: "SHOP-1", name: "商品", moneyCents: 1000, param: "0" };
  const target = "https://shop.example/notify?tracking_id=demo.example&tracking-id=0&tracking%252Eid=%2526";
  for (const protocol of ["epay_v1", "epay_v2"] as const) {
    const callback = buildEpayCallbackUrl(target, order, protocol, protocol === "epay_v1" ? "secret" : keys.privateKey, now);
    const delivered = parseEpayParameters(new URL(callback).search);
    assert.equal(delivered.tracking_id, "demo.example");
    assert.equal(delivered["tracking-id"], "0");
    assert.equal(delivered["tracking%2Eid"], "%26");
    assert.equal(protocol === "epay_v1" ? verifyEpayV1(delivered, "secret") : verifyEpayV2(delivered, keys.publicKey), true);
  }
});

test("order creation parsing allows multi-query callback URLs and matching return out_trade_no without smuggling", () => {
  const notifyUrl = "https://sub.example.com/api/v1/payment/webhook/easypay?instance_id=42&channel=alipay";
  const returnUrl = "https://sub.example.com/payment/result?order_id=99&out_trade_no=SUB2-1&resume_token=tok_abc&status=success";
  const raw = new URLSearchParams({
    pid: "1001", type: "alipay", out_trade_no: "SUB2-1", name: "Sub2API 10.00 CNY", money: "10.00",
    notify_url: notifyUrl, return_url: returnUrl,
  }).toString();

  // Default strict mode still rejects `&` in any parameter value.
  assert.throws(() => parseEpayParameters(raw));

  // Order-creation mode accepts `&` strictly inside notify_url / return_url query strings.
  const parsed = parseEpayParameters(raw, undefined, { allowCallbackUrlAmpersand: true });
  assert.equal(parsed.notify_url, notifyUrl);
  assert.equal(parsed.return_url, returnUrl);

  for (const protocol of ["epay_v1", "epay_v2"] as const) {
    const signed = protocol === "epay_v1"
      ? { ...parsed, sign_type: "MD5", sign: signEpayV1(parsed, "secret") }
      : { ...parsed, timestamp: String(Math.floor(now / 1000)), sign_type: "RSA", sign: signEpayV2({ ...parsed, timestamp: String(Math.floor(now / 1000)) }, keys.privateKey) };
    assert.equal(protocol === "epay_v1" ? verifyEpayV1(signed, "secret") : verifyEpayV2(signed, keys.publicKey), true);

    // Paid return reuses the matching out_trade_no once and signs the complete query.
    const order = { pid: "1001", tradeNo: "202611070001", outTradeNo: "SUB2-1", name: "Sub2API 10.00 CNY", moneyCents: 1000 };
    const returned = buildEpayCallbackUrl(returnUrl, order, protocol, protocol === "epay_v1" ? "secret" : keys.privateKey, now, { allowMatchingOutTradeNo: true });
    const returnedUrl = new URL(returned);
    assert.deepEqual(returnedUrl.searchParams.getAll("out_trade_no"), ["SUB2-1"]);
    const delivered = parseEpayParameters(returnedUrl.search);
    assert.equal(delivered.order_id, "99");
    assert.equal(delivered.out_trade_no, "SUB2-1");
    assert.equal(delivered.resume_token, "tok_abc");
    assert.equal(delivered.status, "success");
    assert.equal(protocol === "epay_v1" ? verifyEpayV1(delivered, "secret") : verifyEpayV2(delivered, keys.publicKey), true);

    // Single-parameter return_url (no `&`) with matching out_trade_no also deduplicates cleanly; mismatched out_trade_no fails.
    const singleParamReturn = buildEpayCallbackUrl("https://sub.example.com/payment/result?out_trade_no=SUB2-1", order, protocol, protocol === "epay_v1" ? "secret" : keys.privateKey, now, { allowMatchingOutTradeNo: true });
    const singleParamUrl = new URL(singleParamReturn);
    assert.deepEqual(singleParamUrl.searchParams.getAll("out_trade_no"), ["SUB2-1"]);
    assert.equal(protocol === "epay_v1" ? verifyEpayV1(parseEpayParameters(singleParamUrl.search), "secret") : verifyEpayV2(parseEpayParameters(singleParamUrl.search), keys.publicKey), true);
    assert.throws(() => appendEpayParameters("https://sub.example.com/payment/result?out_trade_no=OTHER", {}, { allowMatchingOutTradeNo: "SUB2-1" }), { code: "invalid_return_url" });
  }

  // Non-URL fields, callback paths, control characters, malformed queries, reserved fields, and mismatched out_trade_no remain rejected.
  const invalidPayloads: Record<string, string>[] = [
    { pid: "1001", out_trade_no: "SUB2-1", name: "A&B" },
    { pid: "1001", out_trade_no: "SUB2-1", param: "a=1&b=2" },
    { pid: "1001", out_trade_no: "SUB2-1", notify_url: "https://sub.example.com/a&b" },
    { pid: "1001", out_trade_no: "SUB2-1", notify_url: "https://sub.example.com/cb?a=1&b=2\t" },
    { pid: "1001", out_trade_no: "SUB2-1", notify_url: "https://sub.example.com/cb?a=1&sit\tename=Shop" },
    { pid: "1001", out_trade_no: "SUB2-1", notify_url: " https://sub.example.com/cb?a=1&b=2" },
    { pid: "1001", out_trade_no: "SUB2-1", notify_url: "https://sub.example.com/cb?a=1&" },
    { pid: "1001", out_trade_no: "SUB2-1", notify_url: "https://sub.example.com/cb?a=1&&b=2" },
    { pid: "1001", out_trade_no: "SUB2-1", notify_url: "https://sub.example.com/cb?a=1&b=2%263" },
    { pid: "1001", out_trade_no: "SUB2-1", notify_url: "https://sub.example.com/cb?a=1&out_trade_no=SUB2-1" },
    { pid: "1001", out_trade_no: "SUB2-1", return_url: "https://sub.example.com/ret?a=1&trade_status=TRADE_SUCCESS" },
    { pid: "1001", out_trade_no: "SUB2-1", return_url: "https://sub.example.com/ret?a=1&sitename=Shop" },
    { pid: "1001", out_trade_no: "SUB2-1", return_url: "https://sub.example.com/ret?a=1&type=alipay" },
    { pid: "1001", out_trade_no: "SUB2-1", return_url: "https://sub.example.com/ret?a=1&out_trade_no=OTHER" },
  ];
  for (const invalid of invalidPayloads) {
    assert.throws(() => epaySigningContent(invalid, "epay_v1"), JSON.stringify(invalid));
  }
});
