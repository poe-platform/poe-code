import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rgrepCommands } from "../../src/commands/rgrep/index.js";

test("bundled rgrep recursively matches atomic groups and bounds recursion", async (t) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/nested");
  const input = new TextEncoder().encode("abc ac aa\n");
  await writeFuseFile(fs, "/nested/input", input);
  const shell = new Shell({ fs }).use(rgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("LC_ALL=C rgrep -oP '(?>a|ab)c' /nested > /matches");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), "/nested/input:ac\n");
  const bounded = await shell.exec("rgrep -P '(?R)' /nested");
  assert.equal(bounded.exitCode, 2);
  assert.equal(bounded.stdout, "");
  assert.match(bounded.stderr, /PCRE recursion limit exceeded/);
  assert.deepEqual(await readFuseFile(fs, "/nested/input"), input);
});
