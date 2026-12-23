import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool prefers SPIFF resolution and retains JFIF duplicates", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const input = Buffer.from("ffd8ffe800225350494646000102010300000000000800000008030805010000004800000090ffe000104a46494600010200000100010000ffc00011080008000803012200021100031100ffd9", "hex");
  await writeFuseFile(fs, "/image.jpg", input);
  const selected = await shell.exec("exiftool -j -ResolutionUnit -XResolution -YResolution image.jpg");
  assert.equal(selected.exitCode, 0, selected.stderr);
  assert.equal(selected.stderr, "");
  assert.deepEqual(JSON.parse(selected.stdout), [{ SourceFile: "image.jpg", ResolutionUnit: "inches", XResolution: 144, YResolution: 72 }]);
  const duplicates = await shell.exec("exiftool -s -a -G1 -ResolutionUnit image.jpg");
  assert.equal(duplicates.exitCode, 0, duplicates.stderr);
  assert.equal(duplicates.stderr, "");
  assert.equal(duplicates.stdout, "[SPIFF]         ResolutionUnit                  : inches\n[JFIF]          ResolutionUnit                  : None\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), input);
});
