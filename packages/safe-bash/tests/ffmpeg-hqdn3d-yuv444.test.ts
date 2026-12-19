import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { Shell } from "../src/shell/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";

async function denoise(input: Buffer, size: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await shell.exec(`ffmpeg -v error -y -f rawvideo -pixel_format yuv444p -video_size ${size} -framerate 4 -i /in -vf '${filter}' -fps_mode passthrough -pix_fmt yuv444p -f rawvideo /out`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
}

// FFmpeg 5.1.4 WASM preserves all four frames of these high-contrast fixtures.
for (const width of [8, 12]) {
  test(`bundled hqdn3d accepts ${width}x8 YUV444 planes`, async () => {
    const size = width * 8;
    const input = Buffer.from(Array.from({ length: size * 3 * 4 }, (_, i) =>
      Math.floor(i / (size * 3)) * 7 + Math.floor(i / size) % 3 * 61 +
      Math.floor(i % size / width) * 33 + i % width * 17));
    for (const settings of ["2:2:3:3", "1:1:1:1"]) {
      assert.deepEqual(await denoise(input, `${width}x8`, `hqdn3d=${settings}`), input);
    }
  });
}

// FFmpeg 7.0.2 recorded grayscale outputs, applied independently to each YUV444
// plane. Low-contrast moving blocks exercise spatial filtering and frame history.
const lumaDefault = "45a6dfe21129350a42b5d754249ef070ab5b599e3dba32f661ecfe1a5f7e3a92";
for (const [settings, expected] of [
  ["4:4:6:24", [lumaDefault,
    "2a733ec7264c1db7f8dfc01fe85d648dd65bb306ffd70f00777b252adc7be1b4",
    "2a733ec7264c1db7f8dfc01fe85d648dd65bb306ffd70f00777b252adc7be1b4"]],
  ["luma_spatial=8:chroma_spatial=4:luma_tmp=12:chroma_tmp=6", [
    "e56d5833cb6daa66ced3de103b9055ba2561a7cd78cd8f438a610b05b46d5cf6", lumaDefault, lumaDefault]]
] as const) {
  test(`bundled hqdn3d keeps independent plane history with ${settings}`, async () => {
    const input = Buffer.from(Array.from({ length: 1024 * 3 * 3 }, (_, i) =>
      90 + (Math.floor(i % 32 / 4) + Math.floor(i % 1024 / 32 / 8) + Math.floor(i / 3072)) % 5 * 3));
    const output = await denoise(input, "32x32", `hqdn3d=${settings}`);
    assert.equal(output.length, input.length);
    for (let plane = 0; plane < 3; plane++) {
      const hash = createHash("sha256");
      for (let frame = 0; frame < 3; frame++) {
        const start = (frame * 3 + plane) * 1024;
        hash.update(output.subarray(start, start + 1024));
      }
      assert.equal(hash.digest("hex"), expected[plane]);
    }
    const selected = await denoise(input, "32x32", `hqdn3d=${settings},select=eq(t\\,0.5)`);
    assert.deepEqual(selected, output.subarray(2 * 3072));
  });
}
