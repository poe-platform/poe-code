import assert from "node:assert/strict";
import { test } from "node:test";
import { encodeImage, decodeImage } from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

test("bundled WebP preprocessing changes chroma and resets to the default", async () => {
  const width = 80, height = 61, pixels = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    pixels.set([(x * 17 + y * 7) % 256, (x * 13 + y * 23) % 256, (x * 9 + y * 11) % 256, 255], (y * width + x) * 4);
  }
  const fs = createMemoryFuseFileSystem(), command = createMagickCommand();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = {
    command: "magick", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000), stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
  };
  try {
    await writeFuseFile(fs, "/blocks.rgba", pixels);
    const encoded = await command.execute({ ...context, args: [
      "-size", `${width}x${height}`, "-depth", "8", "rgba:/blocks.rgba", "-quality", "45",
      "-write", "/default.webp",
      "-define", "webp:preprocessing=0", "-write", "/zero.webp",
      "-define", "webp:preprocessing=2", "-write", "/full.webp",
      "+define", "webp:preprocessing", "-write", "/reset.webp",
      "-define", "webp:preprocessing=2", "webp:-",
    ] });
    assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
    const zero = await readFuseFile(fs, "/zero.webp"), full = await readFuseFile(fs, "/full.webp");
    assert.notDeepEqual(full, zero);
    assert.deepEqual(await readFuseFile(fs, "/reset.webp"), await readFuseFile(fs, "/default.webp"));
    assert.deepEqual(Buffer.concat(stdout), Buffer.from(full), "buffered stdout and retained output agree");
    stdout.length = 0;
    const decoded = await command.execute({ ...context, args: ["/zero.webp", "/full.webp", "-depth", "8", "rgba:-"] });
    assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), "");
    const rgba = Buffer.concat(stdout);
    assert.equal(rgba.length, pixels.length * 2);
    const chroma = (data: Uint8Array) => Array.from({ length: width * height }, (_, i) => data[i * 4]! - data[i * 4 + 2]!);
    assert.notDeepEqual(chroma(rgba.subarray(0, pixels.length)), chroma(rgba.subarray(pixels.length)));
    for (let frame = 0; frame < 2; frame++) for (let i = 3; i < pixels.length; i += 4)
      assert.equal(rgba[frame * pixels.length + i], pixels[i], "alpha remains exact");
  } finally { await fs.destroy(); }
});

test("the selected image SDK honors WebP preprocessing", () => {
  const width = 80, height = 61;
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : (i * 37 + Math.floor(i / (width * 4)) * 17) % 256);
  const image = { format: "raw" as const, width, height, data, channels: 4 as const, depth: "uchar" as const, space: "srgb" as const, hasAlpha: false, density: 72 };
  const plain = encodeImage(image, { format: "webp", lossless: false, quality: 45 }).data;
  const dithered = encodeImage(image, { format: "webp", lossless: false, quality: 45, preprocessing: 2 }).data;
  assert.notDeepEqual(decodeImage(dithered).data, decodeImage(plain).data);
});
