import assert from "node:assert/strict";
import { test } from "node:test";
import { run } from "./test-helpers.js";

// Source-derived from util-linux v2.40.4 text-utils/hexdump-parse.c (nospace)
// and hexdump-display.c: suppress only the final whitespace byte on the last
// repetition, including repetitions added to match a companion format's size.
for (const [name, suffix, repeated, single] of [
  ["newline", "\\n", "61\n62", "61\n62\n"],
  ["carriage return", "\\r", "61\r62", "61\r62\r"],
  ["form feed", "\\f", "61\f62", "61\f62\f"],
  ["vertical tab", "\\v", "61\v62", "61\v62\v"],
  ["tab", "\\t", "61\t62", "61\t62\t"],
  ["space", " ", "61 62", "61 62 "],
  ["two spaces", "  ", "61  62 ", "61  62  "],
] as const) {
  for (const [mode, args, expected] of [
    ["explicit repeat", ["-e", `2/1 "%02x${suffix}"`], repeated],
    ["extended repeat", ["-e", `/1 "%02x${suffix}"`, "-e", '2/1 "%c"'], repeated + "ab"],
    ["explicit single", ["-e", `1/1 "%02x${suffix}"`], single],
    ["implicit single", ["-e", `/1 "%02x${suffix}"`], single],
  ] as const) {
    test(`${mode} with ${name} respects the exact output budget`, async () => {
      for (const maxOutputBytes of [Infinity, expected.length]) {
        const result = await run([...args], Buffer.from("ab"), {
          dialect: "util-linux", limits: { maxOutputBytes },
        });
        assert.deepEqual(result, { exitCode: 0, stdout: Buffer.from(expected).toString("hex"), stderr: "" });
      }
      const limited = await run([...args], Buffer.from("ab"), {
        dialect: "util-linux", limits: { maxOutputBytes: expected.length - 1 },
      });
      assert.equal(limited.exitCode, 1);
      assert.equal(Buffer.from(limited.stderr, "hex").toString(), "hexdump: output bytes limit exceeded\n");
      assert.ok(limited.stdout.length / 2 <= expected.length - 1);
    });
  }
}
