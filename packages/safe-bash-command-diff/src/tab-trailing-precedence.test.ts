import assert from "node:assert/strict";
import test from "node:test";
import { run } from "./helpers.test-support.js";
import { evalSyncDiff } from "./sync.js";

// Recorded with GNU diffutils 3.10 and 3.12, LC_ALL=C.UTF-8.
const left = "a\tX\n", right = "a       X\n";
const difference = "1c1\n< a\tX\n---\n> a       X\n";
const cases = [
  ["separate", ["-E", "-Z"], left, right, difference],
  ["reversed", ["-Z", "-E"], left, right, difference],
  ["clustered", ["-EZ"], left, right, difference],
  ["reversed cluster", ["-ZE"], left, right, difference],
  ["long options", ["--ignore-tab-expansion", "--ignore-trailing-space"], left, right, difference],
  ["unterminated", ["-EZ"], "a\tX", "a       X", "1c1\n< a\tX\n\\ No newline at end of file\n---\n> a       X\n\\ No newline at end of file\n"],
  ["trailing whitespace on expanded side", ["-EZ"], left, "a       X \t\n", "1c1\n< a\tX\n---\n> a       X \t\n"],
  ["same tabs and missing LF", ["-EZ"], "a\tX", left, ""],
  ["same tabs and trailing spaces", ["-EZ"], "a\tX  \n", left, ""],
  ["standalone E", ["-E"], left, right, ""],
  ["standalone E unterminated", ["-E"], "a\tX", "a       X", ""],
  ["standalone Z", ["-Z"], left, right, difference],
  ["space changes", ["-EZb"], left, right, ""],
  ["all whitespace", ["-ZEw"], left, "aX\n", ""],
] as const;

for (const [name, args, left, right, stdout] of cases) {
  for (const route of ["indexed", "buffered", "stream"] as const) {
    test(`tab/trailing precedence ${name} (${route})`, async () => {
      const input = (async function* () {
        const bytes = Buffer.from(left), chunk = new Uint8Array(7);
        for (let offset = 0; offset < bytes.length; offset += chunk.length) {
          const part = bytes.subarray(offset, offset + chunk.length);
          chunk.set(part);
          yield chunk.subarray(0, part.length);
        }
        chunk.fill(0);
      })();
      const result = await run("diff", [
        ...args, ...(route === "buffered" ? ["-I", "NEVER_MATCH"] : []),
        "--label=left", "--label=right", route === "stream" ? "-" : "left", "right",
      ], {
        buffered: route === "buffered", files: { left, right }, input,
        env: { LC_ALL: "C.UTF-8" },
      });
      try {
        assert.equal(result.exitCode, stdout ? 1 : 0, result.stderr);
        assert.equal(result.stdout, stdout);
        assert.equal(result.stderr, "");
      } finally { await result.fs.destroy(); }
    });
  }

  test(`sync tab/trailing precedence ${name}`, () => {
    assert.equal(evalSyncDiff(undefined, [...args, "left", "right"], path =>
      Buffer.from(path === "left" ? left : right)), stdout ? undefined : "");
  });
}
