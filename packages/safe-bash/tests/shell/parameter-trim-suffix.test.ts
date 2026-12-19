import assert from "node:assert/strict";
import test from "node:test";
import { shellValueBytes } from "../../src/contracts/value.js";
import { prepareParameterTrim } from "../../src/shell/parameter-trim.js";
import type { StringWork } from "../../src/shell/string-operations.js";
import { setup } from "./helpers.js";

function work(): StringWork {
  return {
    remaining: 1_000_000,
    signal: new AbortController().signal,
    exhausted() { assert.fail("unexpected string work limit"); },
  };
}

test("single-character Unicode suffix trims do not allocate subject-sized tables", async context => {
  let allocated = 0;
  for (const name of ["Int32Array", "Uint32Array", "Float64Array"] as const) {
    const original = globalThis[name];
    context.mock.method(globalThis, name, new Proxy(original, {
      construct(target, args) {
        const array = Reflect.construct(target, args) as Int32Array | Uint32Array | Float64Array;
        allocated += array.byteLength;
        return array;
      },
    }));
  }
  for (const size of [128, 8192]) {
    const prefix = "é" + "x".repeat(size);
    for (const [last, pattern, matches] of [
      ["Z", "?", true],
      ["Z", "[A-Z]", true],
      ["z", "[A-Z]", false],
      ["🙂", "?", true],
      ["🙂", "[🙂🙃]", true],
      ["🙂", "[!A-Z]", true],
      ["]", "[]]", true],
    ] as const) {
      for (const operator of ["%", "%%"]) {
        allocated = 0;
        const value = prefix + last;
        const trim = await prepareParameterTrim([{ value: pattern, literal: false }], operator, false, work());
        const result = await trim(value);
        assert.deepEqual(shellValueBytes(result), shellValueBytes(matches ? prefix : value));
        assert.ok(allocated < 1024, `${operator}${pattern} allocated ${allocated} table bytes for ${size} characters`);
      }
    }
  }
});

test("suffix trimming retains empty, quoted, complex and byte-locale behavior", async () => {
  for (const [value, pattern, literal, byteMode, extglob, expected] of [
    ["", "?", false, false, false, ""],
    ["", "[A-Z]", false, false, false, ""],
    ["é?", "?", true, false, false, "é"],
    ["éZ", "[A-Z]", true, false, false, "éZ"],
    ["é[]", "[]", false, false, false, "é"],
    ["é[!]", "[!]", false, false, false, "é"],
    ["éAZ", "[A-Z][A-Z]", false, false, false, "é"],
    ["éAZ", "??", false, false, false, "é"],
    ["éZ", "[[:upper:]]", false, false, false, "é"],
    ["éZ", "@(Z|z)", false, false, true, "é"],
    ["é]", "[\\]]", false, false, false, "é"],
    ["éZ", "?", false, true, false, "é"],
    ["éZ", "[A-Z]", false, true, false, "é"],
    ["AZ", "?", false, true, false, "A"],
    ["AZ", "[A-Z]", false, true, false, "A"],
  ] as const) {
    for (const operator of ["%", "%%"]) {
      const trim = await prepareParameterTrim([{ value: pattern, literal }], operator, byteMode, work(), undefined, undefined, extglob);
      const result = await trim(value);
      assert.deepEqual(shellValueBytes(result), shellValueBytes(expected), `${operator}${pattern}, byteMode=${byteMode}`);
    }
  }
  for (const operator of ["%", "%%"]) {
    const trim = await prepareParameterTrim([{ value: "?", literal: false }], operator, true, work());
    const result = await trim("é🙂");
    assert.equal(Buffer.from(shellValueBytes(result)).toString("hex"), "c3a9f09f99");
  }
});

test("shell suffix expansion trims Unicode endpoints in repeated assignments", async context => {
  const prefix = "é" + "x".repeat(128);
  const { shell } = setup({ env: { LC_ALL: "C.UTF-8", x: prefix + "Z", emoji: prefix + "🙂" } });
  context.after(() => shell.dispose());
  const result = await shell.exec('for i in 1 2; do a="${x%?}"; b="${x%%[A-Z]}"; c="${emoji%?}"; say "$a:$b:$c"; done');
  assert.deepEqual([result.exitCode, result.stderr, result.stdout], [0, "", `${prefix}:${prefix}:${prefix}\n`.repeat(2)]);
});
