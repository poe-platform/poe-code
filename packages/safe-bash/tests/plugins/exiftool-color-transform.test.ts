import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads Adobe ColorTransform labels and numeric JSON", async t => {
  const bytes = new Uint8Array([255, 216, 255, 238, 0, 14, 65, 100, 111, 98, 101, 0, 100, 0, 0, 0, 0, 2, 255, 217]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const label = await shell.exec("exiftool -s3 -ColorTransform /image.jpg");
  assert.equal(label.exitCode, 0, label.stderr);
  assert.equal(label.stdout, "YCCK\n");
  assert.equal(label.stderr, "");
  const numeric = await shell.exec("exiftool -j -n -ColorTransform /image.jpg");
  assert.equal(numeric.exitCode, 0, numeric.stderr);
  assert.equal(numeric.stderr, "");
  assert.deepEqual(JSON.parse(numeric.stdout), [{ SourceFile: "/image.jpg", ColorTransform: 2 }]);
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), bytes);
});
