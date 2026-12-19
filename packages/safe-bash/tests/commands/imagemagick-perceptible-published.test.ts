import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../../src/shell/index.js";
import { imagemagickCommands } from "../../src/commands/imagemagick/portable.js";

test("bundled portable ImageMagick preserves zero epsilon and signed HDRI samples through the Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const input = Uint8Array.from([60, 70, 80, 128, 100, 110, 120, 0]);
  try {
    await writeFuseFile(fs, "/in.rgba", input);
    const identity = await shell.exec("magick -size 2x1 -depth 8 rgba:/in.rgba -perceptible 0 rgba:/zero.rgba");
    assert.equal(identity.exitCode, 0, identity.stderr);
    assert.deepEqual(await readFuseFile(fs, "/zero.rgba"), input);
    const signed = await shell.exec("convert -size 2x1 -depth 8 rgba:/in.rgba -channel RGB -evaluate subtract 25700 -perceptible 10280 -evaluate add 25700 rgba:/signed.rgba");
    assert.equal(signed.exitCode, 0, signed.stderr);
    assert.deepEqual(await readFuseFile(fs, "/signed.rgba"), Uint8Array.from([60, 60, 60, 128, 140, 140, 140, 0]));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled portable ImageMagick rejects invalid epsilon before replacing the output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  const original = new TextEncoder().encode("KEEP");
  try {
    await writeFuseFile(fs, "/out.png", original);
    const result = await shell.exec("magick xc:black -perceptible NaN /out.png");
    assert.equal(result.exitCode, 1);
    assert.ok(result.stderr.includes("invalid argument '-perceptible'"));
    assert.deepEqual(await readFuseFile(fs, "/out.png"), original);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
