import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";

// Recorded GNU diffutils 3.10 output in C and C.UTF-8 locales.
for (const buffered of [false, true]) for (const locale of ["C", "C.UTF-8"]) {
  for (const expand of [false, true]) for (const [input, output, spaces] of [
    ["ab", "ab", 7],
    ["a\bb", "a\bb", 8],
    ["\bb", "b", 8],
    ["a\b\bb", "a\bb", 8],
  ] as const) {
    test(`side backspace ${JSON.stringify(input)}, buffered=${buffered}, locale=${locale}, expand=${expand}`, async () => {
      const result = await run("diff", ["-I", "NEVER_MATCH", "-y", ...(expand ? ["-W19", "-t"] : ["-W15"]), "left", "right"], {
        buffered, env: { LC_ALL: locale }, files: { left: `start\n${input}\nend\n`, right: "start\nac\nend\n" },
      });
      const expected = expand
        ? `start      start\n${output}${" ".repeat(spaces)}| ac\nend        end\n`
        : `start\tstart\n${output}${" ".repeat(spaces - 3)}|\tac\nend\tend\n`;
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, expected, ""]);
    });
  }
}

for (const buffered of [false, true]) {
  test(`right backspaces stay within their column, buffered=${buffered}`, async () => {
    const result = await run("diff", ["-I", "NEVER_MATCH", "-y", "-W19", "-t", "left", "right"], {
      buffered, files: { left: "ac\nac\n", right: "\bb\na\b\bb\n" },
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, "ac       | b\nac       | a\bb\n", ""]);
  });
}

// Recorded GNU diffutils 3.10 clipping and tab-stop cases (C.UTF-8).
for (const buffered of [false, true]) for (const [input, output] of [
  ["12345678\bx", "12345678\bx | ac\n"],
  ["123456789\b\bx", "12345678\bx | ac\n"],
  ["1234567界\bX", "1234567  | ac\n"],
  ["1234567界\b\bX", "1234567X | ac\n"],
  ["123456789\b", "12345678 | ac\n"],
  ["123456789\b\b", "12345678\b  | ac\n"],
  ["\t\bX", "        \bX | ac\n"],
  ["a\b\tX", "a\b         | ac\n"],
] as const) {
  test(`backspace around clipping ${JSON.stringify(input)}, buffered=${buffered}`, async () => {
    const result = await run("diff", ["-I", "NEVER_MATCH", "-y", "-W19", "-t", "left", "right"], {
      buffered, env: { LC_ALL: "C.UTF-8" }, files: { left: input + "\n", right: "ac\n" },
    });
    assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, output, ""]);
  });
}

test("backspace cursor survives streamed blocks and still obeys the output limit", async () => {
  const prefix = "a\b".repeat(8192);
  for (const maxOutputBytes of [32768, 16384]) {
    const result = await run("diff", ["-y", "-W19", "-t", "left", "right"], {
      files: { left: prefix + "\bb\n", right: "ac\n" }, options: { maxOutputBytes },
    });
    if (maxOutputBytes === 32768) {
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [1, prefix + "b        | ac\n", ""]);
    } else {
      assert.equal(result.exitCode, 2);
      assert.equal(result.stdout, "");
      assert.match(result.stderr, /output byte limit exceeded/u);
    }
  }
});
