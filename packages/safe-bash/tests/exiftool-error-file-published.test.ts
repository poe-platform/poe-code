import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool records missing operands while preserving valid reads", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const image = Buffer.from(fixture.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", image);
  await writeFuseFile(fs, "/errors.txt", Buffer.from("previous\n"));
  const result = await shell.exec("exiftool -efile errors.txt -ISO image.jpg missing.jpg");
  assert.equal(result.exitCode, 1);
  assert.equal(result.stdout, "======== image.jpg\nISO                             : 100\n    1 image files read\n    1 files could not be read\n");
  assert.equal(result.stderr, "Error: File not found - missing.jpg\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/errors.txt")).toString(), "previous\nmissing.jpg\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), image);
});
