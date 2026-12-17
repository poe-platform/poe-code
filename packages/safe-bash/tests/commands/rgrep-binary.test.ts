import assert from "node:assert/strict";
import test from "node:test";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { rgrepCommands } from "../../src/commands/rgrep/index.js";

test("bundled rgrep reports binary matches and redirects neighboring text", async (t) => {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/input");
  await writeFuseFile(fs, "/input/binary", Uint8Array.of(97, 0));
  await writeFuseFile(fs, "/input/text", new TextEncoder().encode("a\n"));
  const shell = new Shell({ fs }).use(rgrepCommands());
  t.after(() => shell.dispose());
  const result = await shell.exec("LC_ALL=C rgrep a /input > /matches");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.equal(result.stderr, "rgrep: /input/binary: binary file matches\n");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/matches")), "/input/text:a\n");
  assert.deepEqual(await readFuseFile(fs, "/input/binary"), Uint8Array.of(97, 0));
});
