import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { flags } from "./diff-options.js";
import { run } from "./helpers.test-support.js";
import { evalSyncDiff } from "./sync.js";

test("binary I/O accepts unique prefixes without forcing text", () => {
  const options = flags(["--bin", "left", "right"]);
  assert.equal(options.text, false);
  assert.deepEqual(options.optionArgs, ["--bin"]);
  assert.throws(() => flags(["--binary=yes", "left", "right"]), /unsupported option/u);
});

// GNU diffutils documents binary I/O as the default on byte-stream platforms.
for (const [name, args, left, right, stdout, exitCode] of [
  ["equal CRLF", [], "same\r\n", "same\r\n", "", 0],
  ["different bytes", [], "old\r\n", "new\r\n", "1c1\n< old\r\n---\n> new\r\n", 1],
  ["CRLF differs from LF", [], "same\r\n", "same\n", "1c1\n< same\r\n---\n> same\n", 1],
  ["explicit CR stripping", ["--strip-trailing-cr"], "same\r\n", "same\n", "", 0],
  ["NUL diagnostic", [], "a\0\n", "b\0\n", "Binary files left and right differ\n", 1],
  ["explicit text", ["--text"], "a\0\n", "b\0\n", "1c1\n< a\0\n---\n> b\0\n", 1],
] as const) {
  test(`binary I/O: ${name}`, async () => {
    const result = await run("diff", ["--binary", ...args, "left", "right"], { files: { left, right } });
    try {
      assert.equal(result.exitCode, exitCode, result.stderr);
      assert.equal(result.stderr, "");
      assert.equal(result.stdout, stdout);
      for (const [path, contents] of [["left", left], ["right", right]]) {
        assert.deepEqual(await readFuseFile(result.fs, `/work/${path}`), new TextEncoder().encode(contents));
      }
    } finally { await result.fs.destroy(); }
  });
}

test("synchronous binary equality honors explicit CR stripping", () => {
  const read = (name: string) => new TextEncoder().encode(name === "left" ? "same\r\n" : "same\n");
  assert.equal(evalSyncDiff(undefined, ["--binary", "left", "left"], read), "");
  assert.equal(evalSyncDiff(undefined, ["--binary", "left", "right"], read), undefined);
  assert.equal(evalSyncDiff(undefined, ["--binary", "--strip-trailing-cr", "left", "right"], read), "");
});
