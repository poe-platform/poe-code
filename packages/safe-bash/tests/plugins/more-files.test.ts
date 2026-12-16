import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell, createMemoryFuseFileSystem, moreCommands } from "../../src/index.js";

test("bundled more keeps file banners and startup selection through shell capture", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(moreCommands());
  t.after(() => shell.dispose());
  await writeFuseFile(fs, "/a", new TextEncoder().encode("skip\none"));
  await writeFuseFile(fs, "/b", new TextEncoder().encode("skip\ntwo\n"));
  const result = await shell.exec("more +2 /a /b");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "::::::::::::::\n/a\n::::::::::::::\none::::::::::::::\n/b\n::::::::::::::\ntwo\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/a")), "skip\none");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/b")), "skip\ntwo\n");
});
