import assert from "node:assert/strict";
import { test } from "node:test";
import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool continues alphabetical copy suffixes with aa after z", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const original = new Uint8Array(Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+ip1sAAAAASUVORK5CYII=", "base64"));
  const prior = new TextEncoder().encode("existing copy");
  await writeFuseFile(fs, "/Rose.PNG", original);
  await mkdirFusePath(fs, "/out");
  for (const letter of "abcdefghijklmnopqrstuvwxyz") await writeFuseFile(fs, "/out/R" + letter + ".png", prior);
  const result = await shell.exec("exiftool -o out/R%.lc.png Rose.PNG");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "    1 image files copied\n");
  assert.equal((await readFuseDirectory(fs, "/out")).length, 27);
  assert.deepEqual(await readFuseFile(fs, "/out/Raa.png"), original);
  assert.deepEqual(await readFuseFile(fs, "/Rose.PNG"), original);
  for (const letter of "abcdefghijklmnopqrstuvwxyz") assert.deepEqual(await readFuseFile(fs, "/out/R" + letter + ".png"), prior);
});
