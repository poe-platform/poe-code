import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";

test("bundled ExifTool reports a virtual directory name without inspecting its child", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await mkdirFusePath(fs, "/album");
  const child = new TextEncoder().encode("This child is not an image and must not be inspected.");
  await writeFuseFile(fs, "/album/image.jpg", child);
  const result = await shell.exec("exiftool -list_dir -s3 -FileName album");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "album\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/album/image.jpg"), child);
});
