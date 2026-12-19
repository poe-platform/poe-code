import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads Adobe flags as labels and numeric JSON", async t => {
  const bytes = new Uint8Array([255, 216, 255, 238, 0, 14, 65, 100, 111, 98, 101, 0, 100, 128, 0, 0, 0, 0, 255, 217]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const labels = await shell.exec("exiftool -s3 -APP14Flags0 -APP14Flags1 /image.jpg");
  assert.equal(labels.exitCode, 0, labels.stderr);
  assert.equal(labels.stdout, "Encoded with Blend=1 downsampling\n(none)\n");
  assert.equal(labels.stderr, "");
  const numeric = await shell.exec("exiftool -j -n -APP14Flags0 -APP14Flags1 /image.jpg");
  assert.equal(numeric.exitCode, 0, numeric.stderr);
  assert.deepEqual(JSON.parse(numeric.stdout), [{ SourceFile: "/image.jpg", APP14Flags0: 32768, APP14Flags1: 0 }]);
  assert.equal(numeric.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), bytes);
});
