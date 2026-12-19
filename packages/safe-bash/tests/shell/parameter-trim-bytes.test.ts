import assert from "node:assert/strict";
import test from "node:test";
import { shellValueBytes, shellValueFromBytes } from "../../src/contracts/value.js";
import { prepareParameterTrim } from "../../src/shell/parameter-trim.js";
import type { StringWork } from "../../src/shell/string-operations.js";
import { setup } from "./helpers.js";

for (const operator of ["#", "##", "%", "%%"]) {
  test(`mixed-byte ${operator} misses use linear work and retain original bytes`, async () => {
    for (const size of [128, 512]) {
      const bytes = new Uint8Array(size + 1).fill(97);
      bytes[operator.startsWith("#") ? size : 0] = 255;
      const value = shellValueFromBytes(bytes);
      const work: StringWork = {
        remaining: 64 * bytes.length,
        signal: new AbortController().signal,
        exhausted() { assert.fail("mixed-byte trim exceeded linear work budget"); },
      };
      const trim = await prepareParameterTrim([{ value: operator.startsWith("#") ? "*:" : ":*", literal: false }], operator, false, work);
      const result = await trim(value);
      assert.equal(result, value);
      assert.deepEqual(shellValueBytes(result), bytes);
    }
  });
}

// Preserve the existing choice of bytes for invalid spans, including partial UTF-8 characters.
for (const [hex, pattern, literal, extglob, expected] of [
  ["c3a93afff09f99823a5a", "*:", false, false, ["fff09f99823a5a", "5a", "c3a93afff09f99823a5a", "c3a93afff09f99823a5a"]],
  ["c3a93afff09f99823a5a", ":*", false, false, ["c3a93afff09f99823a5a", "c3a93afff09f99823a5a", "c3a93afff09f9982", "c3a9"]],
  ["c3a9ffc3a9", "?", false, false, ["a9ffc3a9", "ffc3a9", "c3a9ffc3", "c3a9ff"]],
  ["c3a9ffc3a9", "??", false, false, ["c3a9ffc3a9", "c3a9ffc3a9", "c3a9ffc3a9", "c3a9ffc3a9"]],
  ["c3a9ffc3a9", "*?", false, false, ["a9ffc3a9", "", "c3a9ffc3", ""]],
  ["c3a9ffc3a9", "?*", false, false, ["a9ffc3a9", "", "c3a9ffc3", ""]],
  ["c3a9ffc3a9", "[é]", false, false, ["a9ffc3a9", "ffc3a9", "c3a9ffc3", "c3a9ff"]],
  ["c3a9ffc3a9", "*[é]", false, false, ["a9ffc3a9", "", "c3a9ffc3", ""]],
  ["c3a93afff09f99823a5a", "@(*:|Z)", false, true, ["fff09f99823a5a", "5a", "c3a93afff09f99823a", "c3a93afff09f99823a"]],
  ["c3a9ffc3a9", "é", true, false, ["ffc3a9", "ffc3a9", "c3a9ff", "c3a9ff"]],
  ["c3a9ffc3a9", "*", true, false, ["c3a9ffc3a9", "c3a9ffc3a9", "c3a9ffc3a9", "c3a9ffc3a9"]],
  ["c3a9ffc3a9", "", false, false, ["c3a9ffc3a9", "c3a9ffc3a9", "c3a9ffc3a9", "c3a9ffc3a9"]],
] as const) {
  test(`mixed-byte trim keeps span encoding: ${hex}, ${pattern}, literal=${literal}`, async () => {
    for (const [index, operator] of ["#", "##", "%", "%%"].entries()) {
      const trim = await prepareParameterTrim([{ value: pattern, literal }], operator, false, {
        remaining: 100_000,
        signal: new AbortController().signal,
        exhausted() { assert.fail("unexpected work limit"); },
      }, undefined, undefined, extglob);
      const result = await trim(shellValueFromBytes(Buffer.from(hex, "hex")));
      assert.equal(Buffer.from(shellValueBytes(result)).toString("hex"), expected[index], operator);
    }
  });
}

for (const [hex, pattern, operator, expected] of [
  ["c3a9ffc3a9", [42, 255], "#", "c3a9"],
  ["c3a9ffc3a9", [255, 42], "%", "c3a9"],
  ["c3a9ffc3a9", [195], "#", "a9ffc3a9"],
  ["c3a9ffc3a9", [169], "%", "c3a9ffc3"],
] as const) test(`invalid-byte trim pattern: ${pattern}, ${operator}`, async () => {
  const trim = await prepareParameterTrim([
    { value: shellValueFromBytes(Uint8Array.from(pattern)), literal: false },
  ], operator, false, {
    remaining: 100_000,
    signal: new AbortController().signal,
    exhausted() { assert.fail("unexpected work limit"); },
  });
  const result = await trim(shellValueFromBytes(Buffer.from(hex, "hex")));
  assert.equal(Buffer.from(shellValueBytes(result)).toString("hex"), expected);
});

test("a valid byte endpoint cannot hide a later mixed-byte prefix match", async context => {
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8" } });
  context.after(() => shell.dispose());
  const result = await shell.exec("v=$'é:\\xff:tail'; y=${v#??*:}; say \"$y\"");
  assert.deepEqual([result.stdout, result.stderr, result.exitCode], ["tail\n", "", 0]);
});
