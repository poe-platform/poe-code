import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool preserves raw ImageSize through shell substitution", async t => {
  const input = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d4948445200000005000000030802000000d45452af0000000c49444154789c6360200d00000030000116899ad10000000049454e44ae426082", "hex"));
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/image.png", input);
  const result = await shell.exec('size=$(exiftool -s3 -ImageSize# image.png); exiftool -p "$size" image.png');
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "5 3\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/image.png"), input);
});
