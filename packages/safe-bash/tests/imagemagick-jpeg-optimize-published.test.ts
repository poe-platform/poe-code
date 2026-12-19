import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { toByteSource } from "safe-bash-contracts";
import { createMagickCommand } from "../src/commands/imagemagick/index.js";

function tableSize(bytes: Uint8Array): number {
  let size = 0;
  for (let offset = 2; offset < bytes.length;) {
    const marker = bytes[offset + 1]!;
    const length = bytes[offset + 2]! * 256 + bytes[offset + 3]!;
    if (marker === 0xc4) size += length - 2;
    if (marker === 0xda) break;
    offset += length + 2;
  }
  return size;
}

test("bundled ImageMagick selects JPEG Huffman optimization by available memory", async () => {
  const width = 80, height = 61, pixels = new Uint8Array(width * height * 3);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    pixels.set([x * 255 / 79, y * 255 / 60, (x / 79 + y / 60) * 127.5], (y * width + x) * 3);
  }
  const fs = createMemoryFuseFileSystem();
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const command = createMagickCommand();
  const context = {
    command: "magick", fs, cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: toByteSource(""),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } },
  };
  try {
    await writeFuseFile(fs, "/ramp.ppm", Buffer.concat([Buffer.from(`P6\n${width} ${height}\n255\n`), pixels]));
    const result = await command.execute({ ...context, args: [
      "/ramp.ppm", "-quality", "90", "-write", "/default.jpg",
      "-define", "jpeg:optimize-coding=true", "-write", "/optimized.jpg",
      "-define", "jpeg:optimize-coding=false", "-write", "/standard.jpg",
      "+define", "jpeg:optimize-coding", "-write", "/reset.jpg", "jpeg:-",
    ] });
    assert.equal(result.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(tableSize(Buffer.concat(stdout)), 94);
    stdout.length = 0;
    const limited = await command.execute({ ...context, args: [
      "-limit", "memory", "0", "/ramp.ppm", "-quality", "90", "-write", "/limited.jpg",
      "-define", "jpeg:optimize-coding=true", "-write", "/forced.jpg",
      "+define", "jpeg:optimize-coding", "/limited-reset.jpg",
    ] });
    assert.equal(limited.exitCode, 0, Buffer.concat(stderr).toString());
    const names = ["default", "optimized", "standard", "reset", "limited", "forced", "limited-reset"];
    const outputs = await Promise.all(names.map(name => readFuseFile(fs, `/${name}.jpg`)));
    assert.deepEqual(outputs.map(tableSize), [94, 94, 416, 94, 416, 94, 416]);
    const decoded = await command.execute({ ...context, args: [
      "-define", "jpeg:dct-method=islow", ...names.map(name => `/${name}.jpg`), "-depth", "8", "rgba:-",
    ] });
    assert.equal(decoded.exitCode, 0, Buffer.concat(stderr).toString());
    assert.equal(Buffer.concat(stderr).toString(), "");
    const rgba = Buffer.concat(stdout), frameBytes = width * height * 4;
    assert.equal(rgba.length, names.length * frameBytes);
    // ImageMagick 7.1.2-37 Q8, quality 90; recorded RGBA decode with integer IDCT.
    for (let index = 0; index < names.length; index++) {
      assert.equal(createHash("sha256").update(rgba.subarray(index * frameBytes, (index + 1) * frameBytes)).digest("hex"),
        "73d5d5f4118d12f41922899fa5c47d3fec079e090384217ad536002ee915bc39", names[index]);
    }
  } finally {
    await fs.destroy();
  }
});
