import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool extracts a hash-suffixed user parameter without changing the image", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const original = Buffer.from(fixture.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", original);
  const result = await shell.exec("exiftool -userParam 'Name#=Blue' -s3 -Name image.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "Blue\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), original);
});
