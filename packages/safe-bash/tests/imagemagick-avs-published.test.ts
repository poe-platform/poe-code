import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage, encodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

test("bundled ImageMagick writes AVS dimensions and ARGB through suffix, prefix and stdout", async () => {
    const pixels = Uint8Array.from({ length: 17 * 11 * 4 }, (_, i) => (i * 37 + Math.floor(i / 4)) % 256);
    const png = encodeImage({ width: 17, height: 11, data: pixels, format: "png", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true }, { format: "png", pngColorType: 6 }).data;
    const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
    try {
        await writeFuseFile(fs, "/chart.png", png);
        for (const [destination, path] of [["sample.avs", "sample.avs"], ["avs:prefavs", "prefavs"], ["AVS:upper", "upper"], ["avs:-", undefined]] as const) {
            const result = await shell.exec(`magick chart.png ${destination}`);
            assert.equal(result.exitCode, 0, result.stderr);
            assert.equal(result.stderr, "");
            const bytes = path ? await readFuseFile(fs, "/" + path) : result.stdoutBytes;
            // Independent AVS parser: big-endian dimensions, then ARGB8.
            const header = new DataView(bytes.buffer, bytes.byteOffset, 8);
            assert.equal(header.getUint32(0), 17);
            assert.equal(header.getUint32(4), 11);
            assert.equal(bytes.length, 8 + pixels.length);
            for (let i = 0; i < pixels.length; i += 4) {
                assert.deepEqual([...bytes.subarray(8 + i, 12 + i)], [pixels[i + 3], pixels[i], pixels[i + 1], pixels[i + 2]]);
            }
            if (path) {
                const reopened = await shell.exec(`magick avs:${path} -depth 8 rgba:-`);
                assert.equal(reopened.exitCode, 0, reopened.stderr);
                assert.deepEqual(reopened.stdoutBytes, pixels);
            }
        }
        assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["chart.png", "prefavs", "sample.avs", "upper"]);
    } finally { await shell.dispose(); await fs.destroy(); }
});

// Recorded with ImageMagick 7.1.2-35: explicit AVS input / RGBA output.
const input = Buffer.from("0000000200000002ffff00008000ff00000000ffff112233", "hex");
const expected = Buffer.from("ff0000ff00ff00800000ff00112233ff", "hex");

test("the published image runtime decodes AVS alpha and channel order", () => {
  const image = decodeImage(input, { format: "avs" });
  assert.equal(image.format, "avs");
  assert.deepEqual(Buffer.from(image.data), expected);
});

test("bundled ImageMagick identifies and converts AVS by suffix and explicit coder", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    await writeFuseFile(fs, "/input.avs", input);
    await writeFuseFile(fs, "/input.bin", input);
    for (const name of ["input.avs", "avs:input.avs", "AVS:input.bin"]) {
      const identified = await shell.exec(`magick identify -format '%m %w %h;' ${name}`);
      assert.equal(identified.exitCode, 0, identified.stderr);
      assert.equal(identified.stdout, "AVS 2 2;");
      const converted = await shell.exec(`magick ${name} -depth 8 out.png`);
      assert.equal(converted.exitCode, 0, converted.stderr);
      assert.deepEqual(Buffer.from(decodeImage(await readFuseFile(fs, "/out.png")).data), expected);
    }
  } finally { await shell.dispose(); await fs.destroy(); }
});
