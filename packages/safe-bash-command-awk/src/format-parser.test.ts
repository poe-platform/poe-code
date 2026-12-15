import assert from "node:assert/strict";
import test from "node:test";
import {formatted, numeric, string, text, validateFormat} from "./awk-values.js";

test("numeric formats accept one GNU length modifier", () => {
  for (const modifier of ["h", "l", "L"]) {
    for (const [conversion, expected] of [["d", "123"], ["x", "7b"], ["f", "123.000000"]]) {
      const format = `%${modifier}${conversion}`;
      validateFormat(format);
      assert.equal(formatted(format, [numeric(123)], text), expected);
    }
  }
});

test("format scans preserve literal bytes and reject invalid arguments", () => {
  assert.equal(formatted("before%%:%*.*ld:é", [numeric(-8), numeric(4), numeric(123)], text), "before%:0123    :é");
  for (const format of ["%d %d", "%*d", "%.*f"]) {
    assert.throws(() => formatted(format, [numeric(1)], text), /not enough arguments for format/);
  }
  for (const format of ["%q", "%lld", "%", "%Ť"]) {
    assert.throws(() => validateFormat(format), /unsupported format/);
  }
  for (const value of [NaN, Infinity, -Infinity, 9007199254740992]) {
    assert.throws(() => formatted("%*d", [numeric(value), numeric(1)], text), /excessive format width or precision/);
  }
  assert.equal(formatted("%ld", [numeric(123)], text), "123");
});

test("format scans survive memory growth during nested text formatting", () => {
  const prefix = "x".repeat(1_000_000);
  const result = formatted("%s:%ld", [string("nested"), numeric(123)], value =>
    formatted(`${prefix}%s`, [value], text));
  assert.equal(result, `${prefix}nested:123`);
});

test("positional formats reject missing and mixed arguments", () => {
  for (const format of ["%2$d", "%1$*2$d", "%1$.*2$f"]) {
    assert.throws(() => formatted(format, [numeric(1)], text), /not enough arguments for format/);
  }
  for (const format of ["%2$s %s", "%s %2$s", "%2$*s", "%2$.*f"]) {
    assert.throws(() => validateFormat(format), /must use positional arguments/);
  }
  assert.equal(formatted("%*2$s", [string("x"), numeric(3)], text), "  x");
});
