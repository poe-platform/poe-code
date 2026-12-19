import assert from "node:assert/strict";
import { test } from "node:test";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { Shell } from "../src/shell/index.js";
import { createMemoryFuseFileSystem } from "../src/fs/memory/index.js";
import { ffmpegCommands } from "../src/commands/ffmpeg/index.js";
import references from "./fixtures/ffmpeg-scale-interl.json" with { type: "json" };

async function scale(input: Buffer, format: string, size: string, filter: string) {
  const fs = createMemoryFuseFileSystem();
  const shell = new Shell({ fs, cwd: "/" }).use(ffmpegCommands());
  try {
    await writeFuseFile(fs, "/in.raw", input);
    const result = await shell.exec(`ffmpeg -v error -f rawvideo -pixel_format ${format} -video_size ${size} -framerate 4 -i /in.raw -vf ${filter} -fps_mode passthrough -pix_fmt ${format} -bitexact -f rawvideo /out.raw`);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.raw")), input);
    return Buffer.from(await readFuseFile(fs, "/out.raw"));
  } finally {
    await shell.dispose();
    await fs.destroy();
  }
}

for (const interl of [0, 1]) {
  test(`bundled scale interl=${interl} preserves an unchanged YUV420 frame`, async () => {
    const input = Buffer.from(Array.from({ length: 72 }, (_, i) => 16 + (37 * i) % 216));
    assert.deepEqual(await scale(input, "yuv420p", "8x6", `scale=interl=${interl}`), input);
  });
}

// Recorded native FFmpeg 7.0.2 outputs for the same nonuniform grayscale frame.
for (const { interl, hex } of references) {
  test(`bundled scale interl=${interl} matches native bilinear resizing`, async () => {
    const input = Buffer.from(Array.from({ length: 144 }, (_, i) =>
      16 + (i * i + 13 * i + 41 * Math.floor(i / 12)) % 211));
    const output = await scale(input, "gray", "12x12", `scale=w=24:h=24:flags=bilinear:interl=${interl}`);
    assert.equal(output.length, 24 * 24);
    const expected = Buffer.from(hex, "hex");
    // Native and Wasm swscale round some coefficients one byte level apart.
    for (const [i, value] of output.entries()) {
      assert.ok(Math.abs(value - expected[i]!) <= 1, `pixel ${i}: ${value} vs ${expected[i]}`);
    }
  });
}

test("bundled interlaced scale preserves field parity in luma and subsampled chroma", async () => {
  const input = Buffer.from(Array.from({ length: 96 }, (_, i) => (i * 37 + 16) % 256));
  const output = await scale(input, "yuv420p", "8x8", "scale=8:16:flags=neighbor:interl=1");
  const lumaRows = [0, 1, 0, 1, 2, 3, 2, 3, 4, 5, 4, 5, 6, 7, 6, 7];
  const chromaRows = [0, 1, 0, 1, 2, 3, 2, 3];
  const expected = Buffer.concat([
    ...lumaRows.map(row => input.subarray(row * 8, (row + 1) * 8)),
    ...[64, 80].flatMap(offset => chromaRows.map(row => input.subarray(offset + row * 4, offset + (row + 1) * 4)))
  ]);
  assert.deepEqual(output, expected);
});
