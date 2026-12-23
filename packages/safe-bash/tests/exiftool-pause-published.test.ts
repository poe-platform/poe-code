import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/fs/memory";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { Shell } from "../src/shell/index.js";
import { exiftoolCommands } from "../src/commands/exiftool/index.js";
import fixture from "./fixtures/exiftool-diff.json" with { type: "json" };

test("bundled ExifTool completes both pause aliases with supplied LF", { timeout: 2000 }, async t => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(exiftoolCommands());
  t.after(async () => { await shell.dispose(); await fs.destroy(); });
  const original = Buffer.from(fixture.files["image.jpg"], "hex");
  await writeFuseFile(fs, "/image.jpg", original);
  for (const option of ["-k", "-pause"]) {
    const result = await shell.exec("exiftool " + option + " -s3 -ISO image.jpg", {
      stdin: "\n", signal: AbortSignal.timeout(1000),
    });
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "100\n");
    assert.equal(result.stderr, "-- press any key --");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/image.jpg")), original);
  }
});
