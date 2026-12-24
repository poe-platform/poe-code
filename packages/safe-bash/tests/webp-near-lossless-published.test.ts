import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { decodeImage, encodeImage } from "@poe-code/image-ast";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

const width = 80, height = 9, data = new Uint8Array(width * height * 4);
for (let y = 0; y < height; y++) for (let x = 0; x < width; x++)
  data.set([(x * 17 + y * 7) % 256, (x * 13 + y * 23) % 256, (x * 9 + y * 11) % 256, 255], (y * width + x) * 4);
const references = [
  [45, "d2fda34df2fc34be3b5d1d320b9cb656465a249ddf7043f2191f811f016dbcac"],
  [75, "4ecf4099179911fd39884a9faf35c5811c039e181a99c6f45d2d6fcf7349c785"]
] as const;

test("the selected image SDK applies native near-lossless preprocessing only when requested", () => {
  const image = { format: "raw" as const, width, height, data, channels: 4 as const, depth: "uchar" as const, space: "srgb" as const, hasAlpha: false, density: 72 };
  for (const [quality, hash] of references) {
    const options = { format: "webp" as const, lossless: true, quality, webpExact: false };
    const encoded = encodeImage(image, { ...options, webpNearLossless: quality }).data;
    assert.equal(createHash("sha256").update(decodeImage(encoded).data).digest("hex"), hash);
    assert.deepEqual(decodeImage(encodeImage(image, options).data).data, data);
  }
});

test("bundled ImageMagick retains native explicit-quality VP8L pixels", async () => {
  const fs = createMemoryFuseFileSystem(), command = createMagickCommand(), stderr: Uint8Array[] = [];
  try {
    await writeFuseFile(fs, "/in.rgba", data);
    for (const [quality, hash] of references) {
      const result = await command.execute({
        command: "magick", fs, cwd: "/", env: {}, signal: new AbortController().signal, stdin: toByteSource(""),
        stdout: { async write() {} }, stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
        args: ["-size", `${width}x${height}`, "-depth", "8", "rgba:/in.rgba", "-quality", String(quality), "-define", "webp:lossless=true", "/out.webp"]
      });
      assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
      const output = await readFuseFile(fs, "/out.webp");
      assert.ok(Buffer.from(output).includes(Buffer.from("VP8L")));
      assert.equal(createHash("sha256").update(decodeImage(output).data).digest("hex"), hash);
    }
  } finally { await fs.destroy(); }
});
