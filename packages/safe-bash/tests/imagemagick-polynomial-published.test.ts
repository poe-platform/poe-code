import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick rejects fractional polynomial orders without replacing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const original = new TextEncoder().encode("KEEP");
  await writeFuseFile(fs, "/out.rgb", original);
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    const result = await shell.exec("magick -size 1x1 xc:red -distort Polynomial '1.1 0,0 0,0 2,0 2,0 0,2 0,2 2,2 2,2' out.rgb");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("Polynomial") && result.stderr.includes("Invalid order, should be integer 1 to 5, or 1.5"));
    assert.equal(result.stdout, "");
    assert.deepEqual(await readFuseFile(fs, "/out.rgb"), original);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
