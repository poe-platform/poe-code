import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-user-param.json" with { type: "json" };

test("bundled ExifTool keeps base repair separate from force-print", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const bytes = Buffer.from(fixture.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", bytes);
  const result = await shell.exec("exiftool -F -F0 -fixBase -s3 -LensModel image.jpg; exiftool -f -s3 -LensModel image.jpg");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "-\n");
  assert.equal(result.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), bytes);
});
