import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-embedded.json" with { type: "json" };

test("bundled ExifTool extracts indexed JPEG metadata with document labels", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const input = new Uint8Array(Buffer.from(fixture.image, "hex"));
  await writeFuseFile(fs, "/image.jpg", input);
  const result = await shell.exec("exiftool -ee -G3 -s -ISO -Artist image.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, fixture.stdout);
  assert.equal(result.stderr, "");
  assert.deepEqual(await readFuseFile(fs, "/image.jpg"), input);
});
