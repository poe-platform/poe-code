import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";

// ExifTool 13.59 keeps both edited titles before the unrelated Author chunk.
test("bundled ExifTool preserves PNG tag order through shell edits and readback", async t => {
  const input = Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd00000008744558745469746c6500313013458c9200000008744558745469746c650032303868df510000000b74455874417574686f7200426c7565679ff0570000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082", "hex");
  const expected = "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd0000000f695458745469746c650000000000436166c3a998a71f0c0000000f695458745469746c650000000000436166c3a998a71f0c0000000b74455874417574686f7200426c7565679ff0570000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082";
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/image.png", input);
  const edited = await shell.exec('exiftool -Title=Café image.png');
  assert.equal(edited.exitCode, 0, edited.stderr);
  assert.equal(edited.stdout, "    1 image files updated\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/image.png")).toString("hex"), expected);
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.png_original")), input);
  const readback = await shell.exec('exiftool -a -s3 -PNG:all image.png');
  assert.equal(readback.exitCode, 0, readback.stderr);
  assert.ok(readback.stdout.endsWith("Café\nCafé\nBlue\n"), readback.stdout);
});
