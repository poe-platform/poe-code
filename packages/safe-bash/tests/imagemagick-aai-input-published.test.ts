import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Explicit AAI / RGBA reference recorded with @imagemagick/magick-wasm 0.0.47.
const input = Buffer.from("0300000002000000030901014a320e12915b1b23d88428001fad35fe66d642ff", "hex");
const expected = Buffer.from("010903ff0e324aff1b5b91ff2884d8ff35ad1fff42d666ff", "hex");

test("the published image runtime reads explicit AAI input", () => {
  const image = decodeImage(input, { format: "aai" });
  assert.equal(image.format, "aai");
  assert.deepEqual(Buffer.from(image.data), expected);
});

test("bundled ImageMagick identifies and converts AAI by suffix and explicit coder", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.aai", input);
    for (const name of ["input.aai", "aai:input.aai"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${name}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stdout, "AAI 3 2;");
      const converted = await shell.exec(`magick ${name} -depth 8 out.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      assert.deepEqual(Buffer.from(decodeImage(await readFuseFile(fs, "/out.png")).data), expected);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
