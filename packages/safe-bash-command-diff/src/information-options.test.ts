import assert from "node:assert/strict";
import test from "node:test";
import packageMetadata from "../package.json" with { type: "json" };
import { run } from "./helpers.test-support.js";
import { evalSyncDiff } from "./sync.js";

// GNU diffutils 3.10 exits immediately at the first informational option.
for (const args of [["--help"], ["--hel", "--invalid"], ["--help", "--version"], ["missing", "--help"]]) {
  test(`help exits without reading files or stdin: ${args}`, async () => {
    const result = await run("diff", args, { input: { [Symbol.asyncIterator]() { throw new Error("stdin must not be read"); } } });
    try {
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      assert.match(result.stdout, /^Usage: diff /u);
      for (const option of ["--palette", "--tabsize", "--suppress-blank-empty", "--horizon-lines", "--speed-large-files", "--version"]) assert.ok(result.stdout.includes(option));
      assert.equal(evalSyncDiff(undefined, args), result.stdout);
    } finally { await result.fs.destroy(); }
  });
}
for (const args of [["--version"], ["-v"], ["-uvq"], ["--ver", "--invalid"], ["--version", "--help"]]) {
  test(`version reports the Safe Bash package: ${args}`, async () => {
    const result = await run("diff", args);
    try {
      assert.deepEqual([result.exitCode, result.stdout, result.stderr], [0, `diff (Safe Bash) ${packageMetadata.version}\n`, ""]);
      assert.equal(evalSyncDiff(undefined, args), result.stdout);
    } finally { await result.fs.destroy(); }
  });
}
for (const args of [["--invalid", "--help"], ["--help=yes"], ["--version=yes"], ["--", "--help"], ["-L", "--help"]]) {
  test(`information obeys option syntax: ${args}`, async () => {
    const result = await run("diff", args);
    try { assert.equal(result.exitCode, 2); assert.equal(result.stdout, ""); }
    finally { await result.fs.destroy(); }
  });
}
test("informational output respects the output budget", async () => {
  const result = await run("diff", ["--help"], { options: { maxOutputBytes: 10 } });
  try {
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /output byte limit exceeded/u);
  } finally { await result.fs.destroy(); }
});
