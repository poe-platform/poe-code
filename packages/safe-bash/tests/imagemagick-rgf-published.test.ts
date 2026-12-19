import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// Recorded with @imagemagick/magick-wasm 0.0.47, explicit RGF decoding.
const input = Buffer.from("QECP43iOw/Mcj+M4HsPwPIbjODzH8TiO5zEsz2E4jsNxDI/jeI7D8xyP4zgew/A8huM4PMfxOI7nMSzPYTiOw3EMj+N4jsPzHI/jOB7D8DyG4zg8x/E4jucxLM9hOI7DcQyP43iOw/Mcj+M4HsPwPIbjODzH8TiO5zEsz2E4jsNxDI/jeI7D8xyP4zgew/A8huM4PMfxOI7nMSzPYTiOw3EMj+N4jsPzHI/jOB7D8DyG4zg8x/E4jucxLM9hOI7DcQyP43iOw/Mcj+M4HsPwPIbjODzH8TiO5zEsz2E4jsNxDI/jeI7D8xyP4zgew/A8huM4PMfxOI7nMSzPYTiOw3EMj+N4jsPzHI/jOB7D8DyG4zg8x/E4jucxLM9hOI7DcQyP43iOw/Mcj+M4HsPwPIbjODzH8TiO5zEsz2E4jsNxDI/jeI7D8xyP4zgew/A8huM4PMfxOI7nMSzPYTiOw3EMj+N4jsPzHI/jOB7D8DyG4zg8x/E4jucxLM9hOI7DcQyP43iOw/Mcj+M4HsPwPIbjODzH8TiO5zEsz2E4jsNxDI/jeI7D8xyP4zgew/A8huM4PMfxOI7nMSzPYTiOw3EMj+N4jsPzHI/jOB7D8DyG4zg8x/E4jucxLM9hOI7DcQyP43iOw/Mcj+M4HsPwPIbjODzH8TiO5zEsz2E4jsNxDA==", "base64");
const sha256 = "7ac9ddd461e788dea337237efe2a3398252e06ac442bb660427a520da1104593";

test("the published image runtime decodes the 64×64 RGF reference", () => {
  const image = decodeImage(input, { format: "rgf" });
  assert.equal(image.format, "rgf");
  assert.equal(image.width, 64);
  assert.equal(image.height, 64);
  assert.equal(createHash("sha256").update(image.data).digest("hex"), sha256);
});

test("bundled ImageMagick identifies and converts RGF by suffix and explicit coder", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.rgf", input);
    await writeFuseFile(fs, "/input.bin", input);
    for (const name of ["input.rgf", "rgf:input.rgf", "RGF:input.bin"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${name}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stdout, "RGF 64 64;");
      const converted = await shell.exec(`magick ${name} -depth 8 out.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      assert.equal(createHash("sha256").update(decodeImage(await readFuseFile(fs, "/out.png")).data).digest("hex"), sha256);
    }
    await writeFuseFile(fs, "/odd.rgf", Uint8Array.of(9, 3, 0x81, 0xfe, 0x42, 0xff, 0x24, 0));
    const odd = await shell.exec("magick odd.rgf -depth 8 out.png");
    assert.equal(odd.exitCode, 0, odd.stderr);
    assert.equal(createHash("sha256").update(decodeImage(await readFuseFile(fs, "/out.png")).data).digest("hex"), "e11bc034e444794a7686b75950a1c2a5aeedfe09de1985baf992d646000ec9bf");
  } finally { await shell.dispose(); await fs.destroy(); }
});
