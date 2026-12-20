import assert from "node:assert/strict";
import { test } from "node:test";
import { decodeImage } from "@poe-code/image-ast/portable";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { Shell } from "../src/shell/index.js";
import { imagemagickCommands } from "../src/commands/imagemagick/index.js";

// ImageMagick 7.1.2-38 Q16-HDRI: BMP V4 RGB101010/A2, including RGB 516
// and all four alpha values. Upstream now expands every bitfield to full range.
const input = Buffer.from("424da2000000000000007a0000006c0000000500000002000000010020000300000028000000000000000000000000000000000000000000f03f00fc0f00ff030000000000c042475273000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000000ff0500e0ffffffff0100f89f00121840ff070000ff070000001218400100f89fffffffffff0500e0", "hex");
const expected = Buffer.from("0000ff00008180557f8000aaffffffff80007fff80007fffffffffff7f8000aa008180550000ff00", "hex");

// Reordered eight-bit masks, with no alpha mask: alpha stays opaque.
const rgb8 = Buffer.from("Qk1aAAAAAAAAAEIAAAAoAAAAAwAAAAIAAAABACAAAwAAABgAAAAAAAAAAAAAAAAAAAAAAAAA/wAAAAD/AAAAAP8A////AAAAAACAgIAA/wAAAAD/AAAAAP8A", "base64");
const expected8 = Buffer.from("ff0000ff00ff00ff0000ffffffffffff000000ff808080ff", "hex");

test("generic BMP decoding retains full-range normalization", () => {
  assert.deepEqual(Buffer.from(decodeImage(input).data), expected);
});

test("bundled ImageMagick reads BMP bitfields with native expansion in either orientation", async () => {
  const fs = createMemoryFuseFileSystem(), shell = new Shell({ fs, cwd: "/" }).use(imagemagickCommands());
  try {
    for (const [bytes, pixels, width] of [[input, expected, 5], [rgb8, expected8, 3]] as const) {
      for (const topDown of [false, true]) {
        const bmp = Buffer.from(bytes);
        if (topDown) {
          bmp.writeInt32LE(-2, 22);
          const offset = bmp.readUInt32LE(10), stride = width * 4;
          bmp.set(bytes.subarray(offset + stride), offset);
          bmp.set(bytes.subarray(offset, offset + stride), offset + stride);
        }
        await writeFuseFile(fs, "/in.bmp", bmp);
        const result = await shell.exec("magick /in.bmp -depth 8 -write RGBA:/out.raw -format '%wx%h%O;' info:/out.meta");
        assert.equal(result.exitCode, 0, result.stderr);
        assert.equal(result.stderr, "");
        assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), pixels);
        assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out.meta")), `${width}x2+0+0;`);
      }
    }
    await writeFuseFile(fs, "/in.bmp", input);
    const converted = await shell.exec("convert /in.bmp -depth 8 RGBA:/out.raw");
    assert.equal(converted.exitCode, 0, converted.stderr);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
  } finally { await shell.dispose(); await fs.destroy(); }
});
