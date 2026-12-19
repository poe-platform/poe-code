import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-37 Q8: type-3 SUN/RAS ARGB input -> depth 8 RGBA.
const input = Buffer.from("59a66a95000000030000000200000020000000180000000300000000000000000012345601789abc7fdef01280010203fe456789ffabcdef", "hex");
const expected = Buffer.from("12345600789abc01def0127f01020380456789feabcdefff", "hex");

test("the published image runtime preserves Sun raster alpha", () => {
  const image = decodeImage(input);
  assert.equal(image.format, "sun");
  assert.equal(image.width, 3); assert.equal(image.height, 2); assert.equal(image.hasAlpha, true);
  assert.deepEqual(Buffer.from(image.data), expected);
});

test("bundled ImageMagick converts and identifies SUN/RAS with alpha", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.sun", input); await writeFuseFile(fs, "/input.ras", input);
    for (const name of ["input.sun", "sun:input.sun", "input.ras", "ras:input.ras"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${name}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stdout, `${name.endsWith(".ras") ? "RAS" : "SUN"} 3 2;`);
      const converted = await shell.exec(`magick ${name} -depth 8 out.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      assert.deepEqual(Buffer.from(decodeImage(await readFuseFile(fs, "/out.png")).data), expected);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
