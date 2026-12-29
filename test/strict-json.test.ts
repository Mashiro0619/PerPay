import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { parseStrictJson, StrictJsonError } from "../src/http/strict-json.ts";

function bytes(value: string): Buffer {
  return Buffer.from(value, "utf8");
}

describe("strict JSON parsing", () => {
  it("accepts ordinary JSON without requiring canonical whitespace or key order", () => {
    assert.deepEqual(parseStrictJson(bytes(' { "b": 2, "a": [true, null] }\n')), {
      b: 2,
      a: [true, null],
    });
  });

  it("rejects duplicate decoded keys at every object depth", () => {
    for (const input of [
      '{"a":1,"a":2}',
      '{"a":1,"\\u0061":2}',
      '{"outer":{"x":1,"x":2}}',
      '[{"x":1,"x":2}]',
    ]) {
      assert.throws(
        () => parseStrictJson(bytes(input)),
        (error: unknown) => error instanceof StrictJsonError && error.code === "DUPLICATE_KEY",
      );
    }
  });

  it("handles escaped quotes and backslashes without inventing duplicate boundaries", () => {
    assert.deepEqual(parseStrictJson(bytes('{"a\\\"b":1,"a\\\\b":2}')), {
      'a"b': 1,
      "a\\b": 2,
    });
  });

  it("restores the enclosing key set after nested arrays, empty objects and string values", () => {
    const value = '[{"x":{}},{"x":["\\"x\\":1",{"x":2}]}]';
    assert.deepEqual(parseStrictJson(bytes(value)), JSON.parse(value));
    assert.throws(
      () => parseStrictJson(bytes('{"x":' + value + ',"\\u0078":false}')),
      (error: unknown) => error instanceof StrictJsonError && error.code === "DUPLICATE_KEY",
    );
  });

  it("counts values, including empty containers, and reports the first structural violation", () => {
    const code = (expected: string) => (error: unknown) =>
      error instanceof StrictJsonError && error.code === expected;
    assert.deepEqual(parseStrictJson(bytes('[{},[],"x",null,true,-0]'), 2), [{}, [], "x", null, true, -0]);
    for (const token of ["0", "true", "null", '"x"', "{}", "[]"]) {
      assert.throws(() => parseStrictJson(bytes("[" + token + "]"), 1), code("TOO_DEEP"));
    }
    assert.throws(() => parseStrictJson(bytes('{"x":{},"x":[1]}'), 2), code("DUPLICATE_KEY"));
    assert.throws(() => parseStrictJson(bytes('{"x":[1],"x":2}'), 2), code("TOO_DEEP"));
    assert.throws(() => parseStrictJson(bytes('{"x":{},"x":}'), 2), code("INVALID_JSON"));
  });

  it("rejects invalid UTF-8, invalid syntax, and excessive nesting", () => {
    assert.throws(
      () => parseStrictJson(new Uint8Array([0xff])),
      (error: unknown) => error instanceof StrictJsonError && error.code === "INVALID_UTF8",
    );
    assert.throws(
      () => parseStrictJson(bytes('{"a":}')),
      (error: unknown) => error instanceof StrictJsonError && error.code === "INVALID_JSON",
    );
    assert.throws(
      () => parseStrictJson(bytes('[[[0]]]'), 2),
      (error: unknown) => error instanceof StrictJsonError && error.code === "TOO_DEEP",
    );
  });
});
