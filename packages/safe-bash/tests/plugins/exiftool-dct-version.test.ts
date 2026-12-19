import assert from "node:assert/strict";
import { test } from "node:test";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool reads Adobe DCTEncodeVersion in text and JSON", async t => {
  const bytes = new Uint8Array([255, 216, 255, 238, 0, 14, 65, 100, 111, 98, 101, 0, 100, 0, 0, 0, 0, 0, 255, 217]);
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/image.jpg", bytes);
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const text = await shell.exec("exiftool -s3 -n -DCTEncodeVersion /image.jpg");
  assert.equal(text.exitCode, 0, text.stderr);
  assert.equal(text.stdout, "100\n");
  assert.equal(text.stderr, "");
  const json = await shell.exec("exiftool -j -DCTEncodeVersion /image.jpg");
  assert.equal(json.exitCode, 0, json.stderr);
  assert.deepEqual(JSON.parse(json.stdout), [{ SourceFile: "/image.jpg", DCTEncodeVersion: 100 }]);
  assert.equal(json.stderr, "");
});
