import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { run } from "../tests/helpers.js";

// XZ Utils 5.8.3: 0 means success, 1 means error, 2 is reserved for warnings.
for (const command of ["xz", "unxz", "xzcat", "lzma", "unlzma", "lzcat"]) {
  test(`${command} reports usage errors without reading input or changing files`, async () => {
    const fs = createMemoryFuseFileSystem();
    const original = new TextEncoder().encode("keep input");
    await writeFuseFile(fs, "/input", original);
    for (const [flag, message] of [
      ["--not-an-option", "unrecognized option '--not-an-option'"],
      ["--check=invalid", "unsupported XZ integrity check 'invalid'"],
      ["--check", "unsupported XZ integrity check ''"],
    ] as const) {
      const result = await run(command, ["/input", flag], {
        [Symbol.asyncIterator]() { assert.fail("usage errors must not consume stdin"); },
      }, { fs });
      assert.equal(result.exitCode, 1);
      assert.equal(result.stdout.length, 0);
      assert.equal(result.stderr, `${command}: ${message}\n`);
      assert.deepEqual(await readFuseFile(fs, "/input"), original);
      assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["input"]);
    }
    const help = await run(command, ["--help"]);
    assert.equal(help.exitCode, 0);
    assert.equal(help.stderr, "");
    assert.ok(help.stdout.toString().startsWith(`Usage: ${command} `));
  });
}

test("missing input remains an error with no output or files created", async () => {
  const result = await run("xz", ["/missing"]);
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout.length, 0);
  assert.equal(result.stderr, "xz: ENOENT: no such file or directory '/missing'\n");
  assert.deepEqual(await readFuseDirectory(result.fs, "/"), []);
});
