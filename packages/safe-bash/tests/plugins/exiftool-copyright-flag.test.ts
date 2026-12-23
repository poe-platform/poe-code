import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../../src/shell/index.js";
import { exiftoolCommands } from "../../src/commands/exiftool/index.js";

test("bundled ExifTool preserves Photoshop copyright boolean and numeric output", async t => {
  const input = Buffer.from("ffd8ffed001e50686f746f73686f7020332e30003842494d040a0000000000010100ffd9", "hex");
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  await writeFuseFile(fs, "/image.jpg", input);
  const json = await shell.exec("exiftool -j -CopyrightFlag image.jpg");
  assert.equal(json.exitCode, 0, json.stderr);
  assert.equal(json.stderr, "");
  assert.deepEqual(JSON.parse(json.stdout), [{ SourceFile: "image.jpg", CopyrightFlag: true }]);
  const raw = await shell.exec("exiftool -s -a -G1 -n -CopyrightFlag image.jpg");
  assert.equal(raw.exitCode, 0, raw.stderr);
  assert.equal(raw.stderr, "");
  assert.equal(raw.stdout, "[Photoshop]     CopyrightFlag                   : 1\n");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), input);
});
