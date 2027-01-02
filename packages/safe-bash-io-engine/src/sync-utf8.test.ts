import assert from "node:assert/strict";
import { test } from "node:test";
import { evalSyncCat, evalSyncHeadTail, evalSyncTee, evalSyncWc } from "./internal.js";

test("synchronous text commands preserve valid UTF-8 including its BOM", () => {
  const text = "\uFEFF雪\n";
  const input = new TextEncoder().encode(text);
  assert.equal(evalSyncTee(input, []), text);
  assert.equal(evalSyncHeadTail("head", input, []), text);
  assert.equal(evalSyncHeadTail("tail", input, []), text);
  assert.ok(evalSyncCat(input, ["-n"])?.endsWith(text));
  assert.equal(evalSyncWc(input, ["-m"], false)?.trim(), "3");
});

test("synchronous text commands defer invalid or split UTF-8 to the byte executor", () => {
  const invalid = new Uint8Array([0xff, 0x0a]);
  assert.equal(evalSyncTee(invalid, []), undefined);
  assert.equal(evalSyncCat(invalid, []), undefined);
  assert.equal(evalSyncCat(invalid, ["-n"]), undefined);
  assert.equal(evalSyncHeadTail("head", invalid, []), undefined);
  assert.equal(evalSyncHeadTail("tail", invalid, []), undefined);
  assert.equal(evalSyncWc(invalid, ["-m"], false), undefined);
  const valid = new TextEncoder().encode("雪");
  assert.equal(evalSyncHeadTail("head", valid, ["-c", "1"]), undefined);
  assert.equal(evalSyncHeadTail("tail", valid, ["-c", "1"]), undefined);
});

test("synchronous cat decodes concatenated files without replacing malformed bytes", () => {
  const files = new Map([
    ["first", new Uint8Array([0xe9])],
    ["second", new Uint8Array([0x9b, 0xaa])],
    ["invalid", new Uint8Array([0xff])],
  ]);
  assert.equal(evalSyncCat(undefined, ["first", "second"], path => files.get(path)), "雪");
  assert.equal(evalSyncCat(undefined, ["second", "invalid"], path => files.get(path)), undefined);
});

test("line ranges preserve empty lines, final delimiters and unterminated records", () => {
  for (const text of ["", "\n", "\n\n", "雪\n\nb", "雪\n\nb\n"]) {
    const input = new TextEncoder().encode(text);
    const lines = text.match(/[^\n]*\n|[^\n]+$/g) ?? [];
    for (const n of [0, 1, 2, 5]) {
      assert.equal(evalSyncHeadTail("head", input, ["-n", String(n)]), lines.slice(0, n).join(""));
      assert.equal(evalSyncHeadTail("head", input, ["-n", "-" + n]), lines.slice(0, Math.max(0, lines.length - n)).join(""));
      assert.equal(evalSyncHeadTail("tail", input, ["-n", String(n)]), lines.slice(Math.max(0, lines.length - n)).join(""));
      assert.equal(evalSyncHeadTail("tail", input, ["-n", "+" + n]), lines.slice(Math.max(0, n - 1)).join(""));
    }
  }
});

test("wc counts raw bytes independently of UTF-8 and enforces the sync limit", () => {
  const input = new Uint8Array(65536).fill(255);
  assert.equal(evalSyncWc(input, ["-c"], false), "65536\n");
  assert.equal(evalSyncWc(input, ["-cm"], false), undefined);
  assert.equal(evalSyncWc(new Uint8Array(65537), ["-c"], false), undefined);
  assert.equal(evalSyncWc(new TextEncoder().encode("🌍雪\n"), ["-m"], false), "3\n");
});
