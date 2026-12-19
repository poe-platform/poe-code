import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import fixture from "../../image-ast/src/fixtures/palm-direct.json" with { type: "json" };
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

const input = Buffer.from(fixture.input, "base64");
function checkPixels(data: Uint8Array) {
  for (const { x, y, rgba } of fixture.pixels) assert.deepEqual([...data.subarray((y * 64 + x) * 4, (y * 64 + x + 1) * 4)], rgba);
}

test("the published image runtime decodes direct-color Palm bitmaps", () => {
  const image = decodeImage(input);
  assert.equal(image.format, "palm");
  assert.equal(image.width, 64);
  assert.equal(image.height, 64);
  checkPixels(image.data);
});

test("bundled ImageMagick identifies and converts direct-color Palm by suffix and coder", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.palm", input);
    for (const name of ["input.palm", "palm:input.palm"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${name}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stdout, "PALM 64 64;");
      const converted = await shell.exec(`magick ${name} -depth 8 out.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      checkPixels(decodeImage(await readFuseFile(fs, "/out.png")).data);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
