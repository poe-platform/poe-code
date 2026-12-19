import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { encodeImage } from "@poe-code/image-ast";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

const width = 80, height = 61, pixels = new Uint8Array(width * height * 4);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
  const value = 30 + x * 2 + (y % 16 < 8 ? 15 : 0);
  pixels.set([value, value, value, 255], (y * width + x) * 4);
}

test("the selected image runtime honors WebP filter type", () => {
  const image = { width, height, data: pixels, format: "png" as const, channels: 4 as const, depth: "uchar" as const, space: "srgb" as const, hasAlpha: false, density: 72 };
  const options = { format: "webp" as const, lossless: false, quality: 45 };
  const simple = encodeImage(image, { ...options, filterType: 0 }).data;
  const normal = encodeImage(image, { ...options, filterType: 1 }).data;
  assert.notDeepEqual(simple, normal);
  assert.deepEqual(normal, encodeImage(image, options).data);
});

test("bundled ImageMagick applies and resets WebP filter type", async () => {
  const fs = createMemoryFuseFileSystem(), stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const command = createMagickCommand();
  const context = {
    command: "magick", fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
  };
  try {
    await writeFuseFile(fs, "/in.rgba", pixels);
    const result = await command.execute({ ...context, args: [
      "-size", `${width}x${height}`, "-depth", "8", "rgba:/in.rgba", "-quality", "45",
      "-write", "/default.webp", "-define", "webp:filter-type=0", "-write", "/simple.webp",
      "-define", "webp:filter-type=1", "-write", "/normal.webp", "+define", "webp:filter-type", "/reset.webp"
    ] });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    const simple = await readFuseFile(fs, "/simple.webp"), normal = await readFuseFile(fs, "/normal.webp");
    assert.notDeepEqual(simple, normal);
    assert.deepEqual(await readFuseFile(fs, "/default.webp"), normal);
    assert.deepEqual(await readFuseFile(fs, "/reset.webp"), normal);
    const decoded = await command.execute({ ...context, args: ["/simple.webp", "/normal.webp", "-depth", "8", "rgba:-"] });
    assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
    const rgba = Buffer.concat(stdout);
    assert.equal(rgba.length, pixels.length * 2);
    const boundary = (frame: Buffer) => frame.filter((_, i) => i % 4 !== 3 && [15, 16].includes(Math.floor(i / 4) % width));
    assert.notDeepEqual(boundary(rgba.subarray(0, pixels.length)), boundary(rgba.subarray(pixels.length)));
  } finally { await fs.destroy(); }
});
