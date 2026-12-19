import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick computes unclamped integral pixels through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 65536 } }));
  try {
    await writeFuseFile(fs, "/in.ppm", Uint8Array.from([
      ...new TextEncoder().encode("P6\n2 2\n255\n"), 10, 20, 30, 60, 70, 80, 150, 160, 170, 200, 210, 220,
    ]));
    const result = await shell.exec("magick /in.ppm -integral -evaluate Divide 4 -depth 8 rgb:/out.raw");
    assert.equal(result.exitCode, 0, result.stderr);
    const expected = Uint8Array.from([3, 5, 8, 18, 23, 28, 40, 45, 50, 105, 115, 125]);
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), expected);
    const invalid = await shell.exec("magick /in.ppm -integral -evaluate Divide bogus rgb:/out.raw");
    assert.notEqual(invalid.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), expected);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled integral preserves Shell input limits and existing output", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 3 } }));
  try {
    await writeFuseFile(fs, "/in.ppm", new TextEncoder().encode("P3\n1 1\n255\n10 20 30\n"));
    await writeFuseFile(fs, "/out.raw", Uint8Array.of(42));
    const result = await shell.exec("magick /in.ppm -integral rgb:/out.raw");
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("Media input limit exceeded"), result.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.raw"), Uint8Array.of(42));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
