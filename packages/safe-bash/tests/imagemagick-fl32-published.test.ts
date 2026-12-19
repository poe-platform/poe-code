import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Samples recorded from an independent ImageMagick 7.1.2-37 Q8 FL32 decode.
const expected = [1, 9, 3, 1, 14, 50, 74, 18, 161, 41, 227, 35, 52, 32, 124, 52, 1, 9, 3, 137, 161, 41, 227, 171];
const input = new Uint8Array(16 + expected.length * 4), view = new DataView(input.buffer);
input.set([70, 76, 51, 50]);
view.setUint32(4, 2, true); view.setUint32(8, 3, true); view.setUint32(12, 4, true);
expected.forEach((value, i) => view.setFloat32(16 + i * 4, value / 255, true));

test("the published image runtime decodes FL32 floats", () => {
  const image = decodeImage(input);
  assert.equal(image.format, "fl32");
  assert.deepEqual([...image.data], expected);
});

test("bundled ImageMagick identifies and converts FL32 by suffix and explicit coder", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.fl32", input);
    for (const name of ["input.fl32", "fl32:input.fl32"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${name}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stdout, "FL32 3 2;");
      const converted = await shell.exec(`magick ${name} -depth 8 out.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      assert.deepEqual([...decodeImage(await readFuseFile(fs, "/out.png")).data], expected);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
