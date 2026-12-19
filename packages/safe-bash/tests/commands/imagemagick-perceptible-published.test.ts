import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/index.js";

test("upstream ImageMagick rejects the removed perceptible option without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const original = new TextEncoder().encode("KEEP");
  try {
    await writeFuseFile(fs, "/out.png", original);
    const result = await shell.exec("magick xc:black -perceptible NaN /out.png");
    assert.equal(result.exitCode, 11);
    assert.ok(result.stderr.includes("unrecognized option `-perceptible'"));
    assert.deepEqual(await readFuseFile(fs, "/out.png"), original);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
