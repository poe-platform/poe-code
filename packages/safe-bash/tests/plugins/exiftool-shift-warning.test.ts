import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled exiftool warns when shifting a PNG with numeric and nonnumeric titles", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs }).use(exiftoolCommands());
  t.after(() => shell.dispose());
  // ExifTool 13.59: Title chunks 10 and keep become 12 and keep.
  const input = new Uint8Array(Buffer.from("89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd00000008744558745469746c6500313013458c920000000a744558745469746c65006b65657060e8cb6a0000000b74455874417574686f7200426c7565679ff0570000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082", "hex"));
  await writeFuseFile(fs, "/image.png", input);
  const result = await shell.exec("exiftool -Title+=2 image.png");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "    1 image files updated\n");
  assert.equal(result.stderr, "Warning: Can't shift Title (not a number) - image.png\n");
  assert.equal(Buffer.from(await readFuseFile(fs, "/image.png")).toString("hex"), "89504e470d0a1a0a0000000d49484452000000020000000108020000007b40e8dd00000008744558745469746c65003132fd4bedbe0000000a744558745469746c65006b65657060e8cb6a0000000b74455874417574686f7200426c7565679ff0570000000f49444154789c63f8cfc0c0f09f010007ff01ff017f89a70000000049454e44ae426082");
  assert.deepEqual(await readFuseFile(fs, "/image.png_original"), input);
});
