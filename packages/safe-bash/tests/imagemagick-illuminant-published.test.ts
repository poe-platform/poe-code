import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick preserves sRGB and selects the Lab white point", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 65536 } }));
  try {
    const pixels = Uint8Array.of(10, 20, 30, 255, 60, 70, 80, 255, 150, 160, 170, 255, 200, 210, 220, 255);
    await writeFuseFile(fs, "/in.rgba", pixels);
    const png = await shell.exec("magick -size 2x2 -depth 8 rgba:/in.rgba PNG32:/in.png");
    assert.equal(png.exitCode, 0, png.stderr);
    const identity = await shell.exec("magick /in.png -illuminant D65 -depth 8 rgba:- > /out.rgba");
    assert.equal(identity.exitCode, 0, identity.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out.rgba"), pixels);
    const lab = await shell.exec("magick xc:#458abc80 -illuminant D50 -colorspace Lab -set colorspace sRGB -depth 16 -endian MSB rgba:/out.rgba");
    assert.equal(lab.exitCode, 0, lab.stderr);
    const expected = Buffer.from("8d2c784d502f8080", "hex");
    assert.deepEqual(await readFuseFile(fs, "/out.rgba"), new Uint8Array(expected));
    const invalid = await shell.exec("magick -illuminant bogus -size 999999999x999999999 xc:red rgba:/out.rgba");
    assert.notEqual(invalid.exitCode, 0);
    assert.ok(invalid.stderr.includes("width or height exceeds limit"));
    assert.deepEqual(await readFuseFile(fs, "/out.rgba"), new Uint8Array(expected));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});

test("bundled ImageMagick enforces its input budget with an illuminant", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 3 } }));
  try {
    await writeFuseFile(fs, "/in.rgba", Uint8Array.of(10, 20, 30, 255));
    const result = await shell.exec("magick -size 1x1 -depth 8 rgba:/in.rgba -illuminant D50 -colorspace Lab rgba:/out.rgba");
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /Media input limit exceeded/);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
