import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool warns for missing template tags and preserves force output", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const original = Buffer.from(fixture.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", original);
  const missing = await shell.exec("exiftool -p '$ISO | $LensModel | end' image.jpg");
  assert.equal(missing.exitCode, 0);
  assert.equal(missing.stdout, "");
  assert.equal(missing.stderr, "Warning: [Minor] Tag 'LensModel' not defined - image.jpg\n");
  const forced = await shell.exec("exiftool -f -p '$ISO | $LensModel | end' image.jpg");
  assert.equal(forced.exitCode, 0);
  assert.equal(forced.stdout, "100 | - | end\n");
  assert.equal(forced.stderr, "");
  assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), original);
});
