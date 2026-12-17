import assert from "node:assert/strict";
import test from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { tacCommands } from "../../src/commands/tac/index.js";

test("published tac preserves locale separators, redirects, and C-locale errors", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/", env: { LANG: "en_US.UTF-8" } }).use(tacCommands());
  t.after(() => shell.dispose());
  const input = new TextEncoder().encode("Xé:Z");
  await writeFuseFile(fs, "/input", input);
  const matched = await shell.exec("tac -rs '[à-ø]' /input > /output");
  assert.equal(matched.exitCode, 0, matched.stderr);
  assert.equal(matched.stderr, "");
  assert.equal(matched.stdout, "");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/output")), ":ZXé");
  const before = await shell.exec("tac -brs '[[=e=]]' /input");
  assert.equal(before.exitCode, 0, before.stderr);
  assert.equal(before.stderr, "");
  assert.equal(before.stdout, "é:ZX");
  const invalid = await shell.exec("LC_COLLATE=C tac -rs '[à-ø]' /input");
  assert.equal(invalid.exitCode, 1);
  assert.equal(invalid.stdout, "");
  assert.equal(invalid.stderr, "tac: Invalid collation character\n");
  assert.deepEqual(await readFuseFile(fs, "/input"), input);
});
