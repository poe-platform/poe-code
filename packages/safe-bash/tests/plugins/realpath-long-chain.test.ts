import assert from "node:assert/strict";
import test from "node:test";
import { symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem } from "../../src/index.js";
import { realpathCommands } from "../../src/commands/realpath/index.js";

test("bundled realpath -e resolves long chains and reports cycles through the shell", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(realpathCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/target", new Uint8Array());
  for (let index = 40; index >= 0; index--) {
    await symlinkFusePath(fs, index === 40 ? "target" : `link${index + 1}`, `/link${index}`);
  }
  await symlinkFusePath(fs, "cycle", "/cycle");
  const success = await shell.exec("realpath -e /link0");
  assert.equal(success.exitCode, 0, success.stderr);
  assert.equal(success.stdout, "/target\n");
  assert.equal(success.stderr, "");
  const failure = await shell.exec("realpath -e /cycle");
  assert.equal(failure.exitCode, 1);
  assert.equal(failure.stdout, "");
  assert.equal(failure.stderr, "realpath: /cycle: Too many levels of symbolic links\n");
});
