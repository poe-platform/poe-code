import assert from "node:assert/strict";
import test from "node:test";
import { parseNumber, formatNumber } from "./numeric.js";
import { emitPadded } from "./padding.js";
import { fields, unit } from "./selection.js";

test("numeric boundary preserves precision beyond safe integers and signed rounding", () => {
  assert.equal(formatNumber(parseNumber("9007199254740993"), 0n, 0, 0, "from-zero").text, "9007199254740993");
  assert.equal(formatNumber(parseNumber("2", "5", 1, true), 0n, 1, 0, "from-zero").text, "-3");
});

test("selection boundary merges ranges and bounds units and allocation", () => {
  assert.deepEqual(fields("3-5,1-3", false, 2), [[1n, 5n]]);
  assert.throws(() => fields("1,2", false, 1), /field range limit exceeded/);
  assert.equal(unit("2Ki", false), 2048n);
  assert.throws(() => unit("18446744073709551616", false), /invalid unit size/);
});

for (const left of [false, true]) for (const utf8 of [false, true]) test(`padding boundary awaits bounded writes (left=${left}, utf8=${utf8})`, async () => {
  const chunks: string[] = [];
  let writing = false;
  const rendered = utf8 ? "1\xc3\xa9" : "1";
  await emitPadded({ padding: 2050n, left, unicode: false, utf8 }, { async emit(text) {
    assert.equal(writing, false);
    writing = true;
    await Promise.resolve();
    assert.ok(text.length <= 1024);
    chunks.push(text);
    writing = false;
  } }, rendered);
  const spaces = " ".repeat(utf8 ? 2048 : 2049);
  assert.equal(chunks.join(""), left ? rendered + spaces : spaces + rendered);
});
