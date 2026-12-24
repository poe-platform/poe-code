import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { encodeImage, decodeImage } from "@poe-code/image-ast";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

for (const alpha of [false, true]) test(`bundled WebP sharpness changes edges and resets (alpha=${alpha})`, async () => {
  const width = 80, height = 61, pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = 30 + x * 2 + (y % 16 < 8 ? 15 : 0);
    pixels.set([value, value, value, alpha ? (x * 7 + y * 11) % 256 : 255], (y * width + x) * 4);
  }
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const command = createMagickCommand();
  const context = {
    command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
  };
  try {
    await writeFuseFile(fs, "/in.rgba", pixels);
    const result = await command.execute({ ...context, args: [
      "-size", `${width}x${height}`, "-depth", "8", "rgba:/in.rgba", "-quality", "45",
      "-define", "webp:filter-strength=60", "-write", "/base.webp",
      "-define", "webp:filter-sharpness=7", "-write", "/sharp.webp",
      "+define", "webp:filter-sharpness", "-write", "/reset.webp",
      "-define", "webp:filter-sharpness=7", "webp:-",
    ] });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    const base = await readFuseFile(fs, "/base.webp"), sharp = await readFuseFile(fs, "/sharp.webp");
    assert.notDeepEqual(sharp, base);
    assert.deepEqual(await readFuseFile(fs, "/reset.webp"), base);
    assert.deepEqual(Buffer.concat(stdout), Buffer.from(sharp));
    stdout.length = 0;
    const decoded = await command.execute({ ...context, args: ["/base.webp", "/sharp.webp", "-depth", "8", "rgba:-"] });
    assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
    const rgba = Buffer.concat(stdout);
    assert.equal(rgba.length, pixels.length * 2);
    const boundary = (bytes: Uint8Array) => bytes.filter((_, i) => i % 4 !== 3 && ([0, 3].includes(Math.floor(i / 4) % 4) || [0, 3].includes(Math.floor(i / 4 / width) % 4)));
    assert.ok(!Buffer.from(boundary(rgba.subarray(0, pixels.length))).equals(Buffer.from(boundary(rgba.subarray(pixels.length)))), "sharpness changes decoded edge pixels");
    for (const frame of [0, 1]) for (let i = 3; i < pixels.length; i += 4)
      assert.equal(rgba[frame * pixels.length + i], pixels[i]);
    assert.equal(Buffer.concat(stderr).toString(), "");
  } finally { await fs.destroy(); }
});

test("the selected image SDK preserves WebP filter sharpness", () => {
  const width = 32, height = 32, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = 30 + x * 2 + (y % 16 < 8 ? 15 : 0);
    data.set([value, value, value, 255], (y * width + x) * 4);
  }
  const image = { format: "raw" as const, width, height, data, channels: 4 as const, depth: "uchar" as const, space: "srgb" as const, hasAlpha: false, density: 72 };
  const options = { format: "webp" as const, quality: 45, lossless: false };
  const base = encodeImage(image, options).data;
  const sharp = encodeImage(image, { ...options, filterSharpness: 7 }).data;
  assert.ok(!Buffer.from(sharp).equals(Buffer.from(base)), "sharpness changes the encoded header");
  assert.ok(!Buffer.from(decodeImage(sharp).data).equals(Buffer.from(decodeImage(base).data)), "sharpness changes decoded pixels");
});
