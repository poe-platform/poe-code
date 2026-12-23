import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool restores and consumes an original backup, leaving a file without a backup unchanged", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const original = Buffer.from(fixture.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", Buffer.from("edited image"));
  await writeFuseFile(fs, "/image.jpg_original", original);
  for (const summary of ["    1 image files restored from original\n", "    0 original files found\n"]) {
    const result = await shell.exec("exiftool -restore_original image.jpg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    1 image files found\n" + summary);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)), ["image.jpg"]);
  }
});
