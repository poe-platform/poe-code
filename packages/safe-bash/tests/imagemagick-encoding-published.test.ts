import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Original geometric font: Unicode A is a square, B a triangle;
// the Symbol cmap reverses them. Both package owners retain this tiny fixture.
const font = new Uint8Array(readFileSync(new URL("./fixtures/font-encoding/encoding-shapes.ttf", import.meta.url)));

test("bundled ImageMagick selects and resets font character maps through Shell", async () => {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands({ limits: { maxInputBytes: 1024 * 1024 } }));
  try {
    await writeFuseFile(fs, "/font.ttf", font);
    const settings = "magick -font /font.ttf -pointsize 10 -size 12x12";
    const baseline = await shell.exec(`${settings} label:A label:B label:A +append -depth 8 rgb:/default`);
    assert.equal(baseline.exitCode, 0, baseline.stderr);
    const result = await shell.exec(`${settings} -encoding Unicode label:A -encoding Symbol label:A +encoding label:A +append -depth 8 rgb:/out`);
    assert.equal(result.exitCode, 0, result.stderr);
    const actual = await readFuseFile(fs, "/out");
    assert.deepEqual(actual, await readFuseFile(fs, "/default"));
    assert.ok(actual.some((value, index) => index % 108 < 36 && value !== actual[index + 36]));
    const invalid = await shell.exec(`${settings} -encoding AdobeExpert label:A -depth 8 rgb:/out`);
    assert.notEqual(invalid.exitCode, 0);
    assert.ok(invalid.stderr.toLowerCase().includes("encoding"), invalid.stderr);
    assert.deepEqual(await readFuseFile(fs, "/out"), actual);
    const pixels = new Uint8Array([10, 20, 30, 255, 60, 70, 80, 255, 150, 160, 170, 255, 200, 210, 220, 255]);
    await writeFuseFile(fs, "/raw", pixels);
    const png = await shell.exec("magick -size 2x2 -depth 8 rgba:/raw /in.png");
    assert.equal(png.exitCode, 0, png.stderr);
    const unicode = await shell.exec("magick /in.png -encoding Unicode -depth 8 rgba:/plain");
    assert.equal(unicode.exitCode, 0, unicode.stderr);
    assert.deepEqual(await readFuseFile(fs, "/plain"), pixels);
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
});
