import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { bzip2Commands } from "../../src/commands/bzip2/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/index.js";

test("bundled bzip2 passes forced plain input through file and stdin modes", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/plain", new TextEncoder().encode("plain input\n"));
  const shell = new Shell({ fs }).use(bzip2Commands());
  t.after(() => shell.dispose());
  const file = await shell.exec("bzip2 -df /plain");
  assert.equal(file.exitCode, 0, file.stderr);
  assert.equal(file.stdout, "");
  assert.equal(file.stderr, "bzip2: Can't guess original name for /plain -- using /plain.out\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/plain.out")), "plain input\n");
  await assert.rejects(statFusePath(fs, "/plain"), { code: "ENOENT" });
  const stdin = await shell.exec("bunzip2 -f", { stdin: "plain input\n" });
  assert.equal(stdin.exitCode, 0, stdin.stderr);
  assert.equal(stdin.stderr, "");
  assert.equal(stdin.stdout, "plain input\n");
});
