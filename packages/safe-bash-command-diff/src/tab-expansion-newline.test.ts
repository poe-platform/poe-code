import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";
import { evalSyncDiff } from "./sync.js";

// Recorded with GNU diffutils 3.10 and 3.12, LC_ALL=C.
const missingLeft = "1c1\n< a\n\\ No newline at end of file\n---\n> a\n";
const missingRight = "1c1\n< a\n---\n> a\n\\ No newline at end of file\n";
for (const [name, args, left, right, stdout, exitCode] of [
  ["missing left LF", ["-E"], "a", "a\n", missingLeft, 1],
  ["missing right LF", ["-E"], "a\n", "a", missingRight, 1],
  ["long option", ["--ignore-tab-expansion"], "a", "a\n", missingLeft, 1],
  ["brief", ["-E", "--brief"], "a", "a\n", "Files left and right differ\n", 1],
  ["report identical", ["-E", "-s"], "a", "a\n", missingLeft, 1],
  ["case folding", ["-E", "-i"], "A", "a\n", "1c1\n< A\n\\ No newline at end of file\n---\n> a\n", 1],
  ["common leading line", ["-E"], "same\na", "same\na\n", "2c2\n< a\n\\ No newline at end of file\n---\n> a\n", 1],
  ["expanded tabs missing left LF", ["-E"], "a\tX", "a       X\n", "1c1\n< a\tX\n\\ No newline at end of file\n---\n> a       X\n", 1],
  ["expanded tabs missing right LF", ["-E"], "a\tX\n", "a       X", "1c1\n< a\tX\n---\n> a       X\n\\ No newline at end of file\n", 1],
  ["custom tab size", ["-E", "--tabsize=4"], "a\tX", "a   X\n", "1c1\n< a\tX\n\\ No newline at end of file\n---\n> a   X\n", 1],
  ["unified labels", ["-E", "-u", "-Lold", "-Lnew"], "a", "a\n", "--- old\n+++ new\n@@ -1 +1 @@\n-a\n\\ No newline at end of file\n+a\n", 1],
  ["terminated tab equivalence", ["-E"], "a\tX\n", "a       X\n", "", 0],
  ["unterminated tab equivalence", ["-E"], "a\tX", "a       X", "", 0],
  ["space change control", ["-E", "-b"], "a", "a\n", "", 0],
  ["all whitespace control", ["-E", "-w"], "a", "a\n", "", 0],
  ["trailing whitespace control", ["-Z"], "a", "a\n", "", 0],
] as const) {
  for (const buffered of [false, true]) {
    test(`tab expansion ${name} (buffered=${buffered})`, async () => {
      const result = await run("diff", ["-I", "NEVER_MATCH", ...args, "left", "right"], {
        buffered, files: { left, right }, env: { LC_ALL: "C" },
      });
      try {
        assert.equal(result.exitCode, exitCode, result.stderr);
        assert.equal(result.stdout, stdout);
        assert.equal(result.stderr, "");
      } finally { await result.fs.destroy(); }
    });
  }

  test(`sync tab expansion ${name}`, () => {
    assert.equal(evalSyncDiff(undefined, [...args, "left", "right"], name =>
      Buffer.from(name === "left" ? left : right)), exitCode === 0 ? stdout : undefined);
  });
}
