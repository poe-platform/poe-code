import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool orders JPEG reads by descending numeric ISO", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  for (const name of ["image.jpg", "other.jpg"] as const) await writeFuseFile(fs, "/" + name, Buffer.from(fixture.files[name], "hex"));
  const result = await shell.exec("exiftool -fileOrder -ISO -s3 -ISO image.jpg other.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "======== other.jpg\n200\n======== image.jpg\n100\n    2 image files read\n");
  assert.equal(result.stderr, "");
  for (const name of ["image.jpg", "other.jpg"] as const) assert.equal(Buffer.from(await readFuseFile(fs, "/" + name)).toString("hex"), fixture.files[name]);
});
