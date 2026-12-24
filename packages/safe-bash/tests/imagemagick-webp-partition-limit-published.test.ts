import { encodeImage, decodeImage } from "@poe-code/image-ast";
import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

for (const alpha of [false, true]) {
  test(`bundled WebP honors partition pressure with alpha=${alpha}`, async () => {
    const width = 80, height = 61, pixels = new Uint8Array(width * height * 4);
    for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
      const value = (x * 13 + y * 7 + x * y % 37) % 256;
      pixels.set([value, value, value, alpha ? (x * 7 + y * 11) % 256 : 255], (y * width + x) * 4);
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
        "-define", "webp:partition-limit=0", "-write", "/zero.webp",
        "-define", "webp:partition-limit=100", "-write", "/full.webp",
        "+define", "webp:partition-limit", "-write", "/reset.webp",
        "-define", "webp:partition-limit=100", "webp:-",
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
      assert.notDeepEqual(rgba.subarray(0, pixels.length), rgba.subarray(pixels.length));
      for (let frame = 0; frame < 2; frame++) for (let i = 3; i < pixels.length; i += 4)
        assert.equal(rgba[frame * pixels.length + i], pixels[i], "alpha remains exact");
    } finally { await fs.destroy(); }
  });
}

test("the selected image SDK applies WebP partition pressure", () => {
  const width = 80, height = 61, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = (x * 13 + y * 7 + x * y % 37) % 256;
    data.set([value, value, value, 255], (y * width + x) * 4);
  }
  const image = { format: "raw" as const, width, height, data, channels: 4 as const, depth: "uchar" as const, space: "srgb" as const, hasAlpha: false, density: 72 };
  const encode = (partitionLimit: number) => encodeImage(image, { format: "webp", quality: 45, lossless: false, partitionLimit }).data;
  const low = encode(0), high = encode(100);
  assert.notDeepEqual(low, high);
  assert.notDeepEqual(decodeImage(low).data, decodeImage(high).data);
});
