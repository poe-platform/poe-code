import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Six 32x24 frames from the recorded FFmpeg 5.1.4 Wasm reference. Each plane
// varies independently, including samples outside the limited YUV range.
const yuv444 = Buffer.from(Array.from({ length: 6 * 2304 }, (_, i) => {
  const sample = i % 2304;
  return (Math.floor(i / 2304) * 67 + Math.floor(sample / 768) * 71 +
    sample % 768 * 13 + Math.floor(sample % 768 / 32) * 9) % 256;
}));

for (const filter of ["smartblur", "smartblur=1:1:0", "smartblur=1:0:0"]) {
  test(`bundled ${filter} retains all six YUV444P frames and their three planes`, async () => {
    const output = await blur(yuv444, "yuv444p", "32x24", 25, filter);
    assert.equal(output.length, yuv444.length);
    if (filter === "smartblur=1:0:0") assert.deepEqual(output, yuv444);
    else assert.equal(createHash("sha256").update(output).digest("hex"),
      "3dcecf946fe72ba9c78f8a80811b4efb115db65b42127aac2e989d8ba36f5bc6");
  });
}

// Four 32x32 YUV420P frames: varying luma, distinct constant chroma per frame.
const yuv420 = Buffer.from(Array.from({ length: 4 * 1536 }, (_, i) => {
  const frame = Math.floor(i / 1536), sample = i % 1536;
  return sample < 1024 ? 20 + (sample % 32 * 3 + Math.floor(sample / 32) * 5 + frame * 19) % 200
    : sample < 1280 ? 90 + frame * 7 : 150 - frame * 5;
}));

for (const options of ["lr=2", "luma_radius=2", "ls=0.5", "luma_strength=0.5", "lt=4", "luma_threshold=4", "ls=0"]) {
  test(`bundled smartblur=${options} accepts YUV420P and preserves native chroma`, async () => {
    const output = await blur(yuv420, "yuv420p", "32x32", 4, `smartblur=${options}`);
    assert.equal(output.length, yuv420.length);
    if (options === "ls=0") assert.deepEqual(output, yuv420);
    else for (let frame = 0; frame < 4; frame++) {
      const start = frame * 1536;
      assert.notDeepEqual(output.subarray(start, start + 1024), yuv420.subarray(start, start + 1024));
      assert.deepEqual(output.subarray(start + 1024, start + 1536), yuv420.subarray(start + 1024, start + 1536));
    }
  });
}

async function blur(input: Buffer, format: string, size: string, rate: number, filter: string): Promise<Buffer> {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", format, "-video_size", size,
        "-framerate", String(rate), "-i", "/in", "-vf", filter, "-vsync", "0", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    return Buffer.from(await readFuseFile(fs, "/out"));
  } finally {
    await fs.destroy();
  }
}
