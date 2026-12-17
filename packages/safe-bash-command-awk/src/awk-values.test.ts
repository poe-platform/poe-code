import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { Budget } from "safe-bash-io-engine/commands/text-programs/shared";
import { string, inputValue, inputValueFromSlice, formatted, numeric, text, number } from "./awk-values.js";
import { formatNumber } from "./float.js";

test("string detachment preserves UTF-16 units at the short-string boundary", () => {
  const units = "\0\u00ff\u0100\ud800x\udfff\ud83d\ude00";
  for (let length = 0; length <= 17; length++) {
    for (let offset = 0; offset < units.length; offset++) {
      const value = units.repeat(4).slice(offset, offset + length);
      assert.deepEqual(string(value), { kind: "string", text: value });
    }
  }
});

test("dynamic scalars do not share tenant data through module caches", () => {
  for (const value of ["tenant-secret", "\ud800", "\u0100", "a\udfff"]) {
    assert.deepEqual(string(value), { kind: "string", text: value });
    assert.notEqual(string(value), string(value));
  }
  assert.notEqual(inputValue("secret"), inputValue("secret"));
  assert.notEqual(inputValueFromSlice("a secret b", 2, 8), inputValueFromSlice("a secret b", 2, 8));
});

for (const [text, expected] of [
  ["0x10", 0], ["0X1A", 0], ["+0x10", 0], ["-0X1A", 0], [" \t0x10", 0],
  ["12tail", 12], ["-12.5tail", -12.5], ["+.5e2tail", 50], ["1e+tail", 1],
  ["010", 10], ["text", 0], ["", 0],
] as const) test(`awk string-to-number conversion reads a decimal prefix: ${JSON.stringify(text)}`, () => {
  assert.equal(number(string(text)), expected);
  assert.equal(number(inputValue(text)), expected);
});

for (const [format, value, expected] of [
  ["%.0f", 0.5, "0"], ["%.0f", 1.5, "2"], ["%.0f", 2.5, "2"],
  ["%.1f", 0.25, "0.2"], ["%.1f", 0.75, "0.8"],
  ["%.0f", -2.5, "-2"], ["%.1f", -0.25, "-0.2"],
  ["%.0f", -0.5, "-0"], ["%+.0f", -0, "-0"],
  ["%.2f", 2.675, "2.67"], ["%.2f", 2.685, "2.69"],
  ["%.0f", 0.5000000000000001, "1"], ["%.0f", 0.49999999999999994, "0"],
  ["%.0f", 1e21, "1000000000000000000000"],
  ["%.0e", 2.5, "2e+00"], ["%.0E", 3.5, "4E+00"],
  ["%.1e", 1.25, "1.2e+00"], ["%.1e", 1.75, "1.8e+00"],
  ["%.0e", 9.5, "1e+01"], ["%.1e", 9.96875, "1.0e+01"],
  ["%.1g", 2.5, "2"], ["%.0g", 2.5, "2"], ["%.1G", 3.5, "4"],
  ["%.2g", 1.25, "1.2"], ["%.2g", 1.75, "1.8"],
  ["%.1g", 9.5, "1e+01"], ["%.2g", 99.5, "1e+02"],
  ["%.1g", 0.000099999, "0.0001"], ["%.1g", 0.0000099999, "1e-05"],
  ["%#.0f", 2.5, "2."], ["%#.0e", 2.5, "2.e+00"],
  ["%#.1g", 2.5, "2."], ["%#.2g", 99.5, "1.e+02"],
  ["%#.2g", -99.5, "-1.e+02"], ["%#.3G", 999.5, "1.E+03"],
  ["%#.2g", 100, "1.0e+02"], ["%#.2g", 999.5, "1.0e+03"],
  ["%+.1f", 0.25, "+0.2"], ["%08.1f", -0.25, "-00000.2"],
  ["%.0f", 0, "0"], ["%.0e", 0, "0e+00"], ["%#.3g", 0, "0.00"],
  ["%.1g", Number.MIN_VALUE, "5e-324"], ["%.1g", Number.MAX_VALUE, "2e+308"],
  ["%.101f", 0.25, "0.25" + "0".repeat(99)],
  ["%.101e", 0.25, "2.5" + "0".repeat(100) + "e-01"],
  ["%.101g", 0.25, "0.25"],
  ["%.100g", 0.000125, "0.000125000000000000002602085213965210641617886722087860107421875"],
  ["%.1100f", 0.25, "0.25" + "0".repeat(1098)],
  ["%.1100e", 0.25, "2.5" + "0".repeat(1099) + "e-01"],
  ["%#.1100g", 0.25, "0.25" + "0".repeat(1098)],
] as const) test(`floating format ${format} of ${value} matches awk`, () => {
  assert.equal(formatted(format, [numeric(value)], text), expected);
  const budget = new Budget({ signal: new AbortController().signal } as CommandContext, { maxBufferBytes: expected.length });
  assert.equal(formatted(format, [numeric(value)], text, budget), expected);
});

test("float admission preserves thrown values and restores nested calls", () => {
  for (const failure of [undefined, null, new Error("cancelled")]) {
    assert.throws(() => formatNumber(1, 1_000_000_000, "f", "", 0, () => { throw failure; }), error => error === failure);
    assert.equal(formatNumber(2.5, 0, "f", "", 0, () => {}), "2");
  }
  assert.equal(formatNumber(1.25, 1, "f", "", 0, length => {
    assert.equal(length, 3);
    assert.equal(formatNumber(2.5, 0, "f", "", 0, inner => { assert.equal(inner, 1); }), "2");
  }), "1.2");
});

test("Wasm output admission preserves unsigned lengths above 2 GiB", () => {
  const denied = new Error("denied before allocation");
  for (const [conversion, precision, alternate] of [["f", 2147483646, false], ["g", 2147483647, true]] as const) {
    assert.throws(() => formatNumber(1, precision, conversion, alternate ? "#" : "", 0, length => {
      assert.equal(length, 2147483648);
      throw denied;
    }), error => error === denied);
  }
});

test("nonfinite formatting ignores precision and admits padding before allocating it", () => {
  const context = {signal: new AbortController().signal} as CommandContext;
  for (const format of ["%.1000000000g", "%#.1000000000x", "%+G"]) {
    const expected = format.endsWith("G") ? "+INF" : "+inf";
    assert.equal(formatted(format, [numeric(Infinity)], text, new Budget(context, {maxBufferBytes: 4, maxSteps: 100})), expected);
    assert.throws(() => formatted(format, [numeric(Infinity)], text, new Budget(context, {maxBufferBytes: 3, maxSteps: 100})), /text buffer limit exceeded/);
  }
  assert.throws(() => formatted("%1000000000g", [numeric(Infinity)], text, new Budget(context, {maxBufferBytes: 4, maxSteps: 100})), /text buffer limit exceeded/);
  assert.throws(() => formatted("%.1000000000g", [numeric(1)], text, new Budget(context, {maxBufferBytes: 4, maxSteps: 100})), /step limit exceeded/);
});

test("numeric formatting admits complete fields without wrapping Wasm widths", () => {
  const context = {signal: new AbortController().signal} as CommandContext;
  for (const format of ["%1000000000d", "%4294967296u", "%9007199254740991x", "%.1000000000d", "%#.2147483647x"]) {
    assert.throws(() => formatted(format, [numeric(-1)], text, new Budget(context, {maxBufferBytes: 1024})), /text buffer limit exceeded/);
  }
  for (const [format, expected] of [["%+#012.5x", "     0x00001"], ["%+012d", "+00000000001"], ["%#.0o", "01"]]) {
    assert.equal(formatted(format!, [numeric(1)], text, new Budget(context, {maxBufferBytes: expected!.length})), expected);
    assert.throws(() => formatted(format!, [numeric(1)], text, new Budget(context, {maxBufferBytes: expected!.length - 1})), /text buffer limit exceeded/);
  }
});

test("default integer spelling ignores float formats and retains buffer limits", () => {
  const context = {signal: new AbortController().signal} as CommandContext;
  const expected = "1000000000000000000000";
  assert.equal(text(numeric(1e21), "%.2e", new Budget(context, {maxBufferBytes: expected.length})), expected);
  assert.throws(() => text(numeric(1e21), "%.2e", new Budget(context, {maxBufferBytes: expected.length - 1})), /text buffer limit exceeded/);
});
