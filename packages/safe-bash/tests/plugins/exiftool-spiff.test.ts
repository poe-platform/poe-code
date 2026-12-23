import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool retains SPIFF dimensions alongside JPEG frame values", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  const input = Buffer.from("ffd8ffe800225350494646000102010300000000000800000008030805010000004800000090ffc00011080008000803012200021100031100ffd9", "hex");
  await writeFuseFile(fs, "/image.jpg", input);
  const result = await shell.exec("exiftool -s -a -G1 -ImageWidth image.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stderr, "");
  assert.equal(result.stdout, "[SPIFF]         ImageWidth                      : 8\n[File]          ImageWidth                      : 8\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), input);
});
