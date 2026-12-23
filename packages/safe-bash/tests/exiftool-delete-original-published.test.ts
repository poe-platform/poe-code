import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool deletes only the explicit backup and accepts its absence", async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const image = Buffer.from(fixture.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", image);
  await writeFuseFile(fs, "/image.jpg_original", new Uint8Array([1, 2, 3]));
  await writeFuseFile(fs, "/other.jpg_original", new Uint8Array([4, 5, 6]));
  for (const summary of ["    1 original files deleted\n", "    0 original files found\n"]) {
    const result = await shell.exec("exiftool '-delete_original!' image.jpg");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "    1 image files found\n" + summary);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), image);
    assert.deepEqual(await readFuseFile(fs, "/other.jpg_original"), new Uint8Array([4, 5, 6]));
    await assert.rejects(statFusePath(fs, "/image.jpg_original"), { code: "ENOENT" });
  }
});
