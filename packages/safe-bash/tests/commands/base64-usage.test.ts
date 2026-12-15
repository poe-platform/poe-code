import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { base64Commands } from "../../src/commands/base64/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled base64 returns GNU usage status and preserves redirection", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(base64Commands());
  try {
    for (const [args, stderr] of [
      ["-x", "base64: invalid option -- 'x'\nTry 'base64 --help' for more information.\n"],
      ["-wno", "base64: invalid wrap size: 'no'\n"],
    ]) {
      const invalid = await shell.exec(`base64 ${args} > /encoded`, { stdin: "foo" });
      assert.deepEqual([invalid.exitCode, invalid.stdout, invalid.stderr], [1, "", stderr]);
      assert.deepEqual(await readFuseFile(fs, "/encoded"), new Uint8Array());
    }

    const valid = await shell.exec("base64 -w0", { stdin: "foo" });
    assert.equal(valid.exitCode, 0);
    assert.equal(valid.stdout, "Zm9v");
    assert.equal(valid.stderr, "");
  } finally {
    await shell.dispose();
  }
});
