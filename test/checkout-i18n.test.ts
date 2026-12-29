import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  getCheckoutMessages,
  parseAcceptLanguage,
  resolveCheckoutLocale,
} from "../src/shared/checkout-i18n.ts";

describe("checkout i18n locale negotiation", () => {
  it("parses Accept-Language weights and maps Traditional Chinese, Simplified Chinese, and English", () => {
    assert.equal(parseAcceptLanguage(null), "zh-CN");
    assert.equal(parseAcceptLanguage(""), "zh-CN");
    assert.equal(parseAcceptLanguage("*"), "zh-CN");
    assert.equal(parseAcceptLanguage("not_a_tag!!!"), "zh-CN");
    assert.equal(parseAcceptLanguage("en-US,en;q=0.9,zh-CN;q=0.8"), "en");
    assert.equal(parseAcceptLanguage("ja-JP,en-GB;q=0.7,zh-TW;q=0.9"), "zh-TW");
    assert.equal(parseAcceptLanguage("ja-JP,zh-CN;q=0.8"), "zh-CN");
    assert.equal(parseAcceptLanguage("zh-HK,zh;q=0.8,en;q=0.5"), "zh-TW");
    assert.equal(parseAcceptLanguage("zh-Hant-SG;q=1,en;q=0.8"), "zh-TW");
    assert.equal(parseAcceptLanguage("en;q=0,zh-CN;q=0.5"), "zh-CN");
    assert.equal(parseAcceptLanguage("fr-FR,de-DE;q=0.8"), "en");
    assert.equal(parseAcceptLanguage("ja-JP"), "en");
    assert.equal(parseAcceptLanguage("ko-KR,*;q=0.5"), "en");
    // Strict RFC 9110 q-values: out-of-range or malformed q must be ignored (q=0), never promoted to 1.
    assert.equal(parseAcceptLanguage("en-US;q=2,zh-TW;q=0.5"), "zh-TW");
    assert.equal(parseAcceptLanguage("en-US;q=1.5,zh-TW;q=0.5"), "zh-TW");
    assert.equal(parseAcceptLanguage("en-US;q=0.5.3,zh-TW;q=0.5"), "zh-TW");
    assert.equal(parseAcceptLanguage("en-US;q=invalid,zh-TW;q=0.5"), "zh-TW");
    assert.equal(parseAcceptLanguage("en-US;q=-0.5,zh-TW;q=0.5"), "zh-TW");
    assert.equal(parseAcceptLanguage("en-US;q=0.1234,zh-TW;q=0.5"), "zh-TW");
    // Bounded parsing ignores unbounded trailing entries beyond 256 bytes / 16 tags.
    const hugeWildcardHeader = "*,".repeat(200) + "en-US;q=1";
    assert.equal(parseAcceptLanguage(hugeWildcardHeader), "zh-CN");
    const hugeOtherHeader = "fr-FR,".repeat(200) + "zh-CN;q=1";
    assert.equal(parseAcceptLanguage(hugeOtherHeader), "en");
  });

  it("retains the first highest-weight match and treats other languages only as fallback", () => {
    assert.equal(parseAcceptLanguage("fr,zh_Hant;q=0.6,en;q=0.6,zh-CN;q=0.1"), "zh-TW");
    assert.equal(parseAcceptLanguage("en;q=0.7,zh-HK;q=0.9,zh;q=0.9"), "zh-TW");
    assert.equal(parseAcceptLanguage("fr;q=0,en;q=0,*"), "zh-CN");
    assert.equal(parseAcceptLanguage("zh-HK;q=1;q=0.2,en;q=0.3"), "en");
    assert.equal(resolveCheckoutLocale("auto", [...Array<string>(16).fill("fr"), "zh-CN"]), "en");
    assert.equal(resolveCheckoutLocale("auto", ["zh_MO", "en"]), "zh-TW");
  });

  it("honors explicit configured locales over Accept-Language and resolves auto mode", () => {
    assert.equal(resolveCheckoutLocale("en", "zh-CN,zh;q=0.9"), "en");
    assert.equal(resolveCheckoutLocale("zh-TW", "en-US"), "zh-TW");
    assert.equal(resolveCheckoutLocale("zh-CN", "en-US"), "zh-CN");
    assert.equal(resolveCheckoutLocale("auto", "en-US,en;q=0.9"), "en");
    assert.equal(resolveCheckoutLocale("auto", ["zh-HK", "en-US"]), "zh-TW");
    assert.equal(resolveCheckoutLocale("auto", ["ja-JP", "zh-CN"]), "zh-CN");
    assert.equal(resolveCheckoutLocale("auto", ["ja-JP", "ko-KR"]), "en");
    assert.equal(resolveCheckoutLocale("auto", []), "zh-CN");
    assert.equal(resolveCheckoutLocale("auto", ["*"]), "zh-CN");
    assert.equal(resolveCheckoutLocale(undefined, "en-US"), "zh-CN");
  });

  it("provides complete localized message bundles for all supported locales", () => {
    for (const locale of ["zh-CN", "zh-TW", "en"] as const) {
      const m = getCheckoutMessages(locale);
      assert.ok(m.states.UNPAID.heading.length > 0);
      assert.ok(m.confirmedTabTitle("Shop").includes("Shop"));
      assert.ok(m.actions.returnMerchantCountdown(5).includes("5s"));
    }
    assert.equal(getCheckoutMessages("en").states.UNPAID.heading, "Pay with Alipay");
    assert.equal(getCheckoutMessages("zh-TW").states.UNPAID.heading, "支付寶付款");
  });
});
