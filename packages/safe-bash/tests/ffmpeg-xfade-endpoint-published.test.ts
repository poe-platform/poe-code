import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { toByteSource } from "safe-bash-contracts";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 vf_xfade.c renders the paired frame that satisfies the strict
// elapsed > duration completion check, then forwards B on the next activation.
// At zero progress, wipeleft keeps A's first column (x > 0 selects B).
const wipeleftRows = [
  [20, 20, 20, 20], [30, 30, 30, 30], [40, 40, 40, 150],
  [50, 50, 160, 160], [60, 170, 170, 170], [70, 180, 180, 180],
  [190, 190, 190, 190], [200, 200, 200, 200]
];

for (const [aFrames, bFrames] of [[6, 6], [8, 8], [4, 6]] as const) {
  test(`bundled ffmpeg wipeleft endpoint with ${aFrames} A frames and ${bFrames} B frames`, async () => {
    const first = Buffer.concat(Array.from({ length: aFrames }, (_, i) => Buffer.alloc(8, 20 + i * 10)));
    const second = Buffer.concat(Array.from({ length: bFrames }, (_, i) => Buffer.alloc(8, 130 + i * 10)));
    const expected = Buffer.from(wipeleftRows.slice(0, bFrames).flatMap((row, frame) =>
      frame < aFrames ? [...row, ...row] : Array<number>(8).fill(130 + frame * 10)));
    await checkTransition(first, second, "gray", "4x2", "wipeleft", "0", expected);
  });
}

for (const transition of ["wipeup", "wipetl"]) {
  test(`bundled ffmpeg ${transition} retains A through PTS 7 and forwards B at PTS 8`, async () => {
    const first = Buffer.alloc(10 * 32 * 32 * 3, 11);
    const second = Buffer.alloc(8 * 32 * 32 * 3, 95);
    // Offset 0.5 at 4 fps: two leading A frames, four transition frames,
    // endpoint and first post-endpoint pair, then two complete B frames.
    const expected = Buffer.concat([32, 32, 32, 24, 16, 8, 0, 0, -1, -1].map(boundary =>
      Buffer.from(Array.from({ length: 32 * 32 * 3 }, (_, i) => {
        const x = i % 32, y = Math.floor(i / 32) % 32;
        return y <= boundary && (transition === "wipeup" || x <= boundary) ? 11 : 95;
      }))));
    await checkTransition(first, second, "gbrp", "32x32", transition, "0.5", expected);
  });
}

test("bundled ffmpeg rectcrop keeps the black border at PTS 6 and 7 before forwarding B", async () => {
  const frameBytes = 32 * 32 * 3;
  const first = Buffer.from(Array.from({ length: 8 * frameBytes }, (_, i) => (19 * i + 11) % 256));
  const second = Buffer.from(Array.from({ length: 8 * frameBytes }, (_, i) => (13 * i + 95) % 256));
  // Recorded FFmpeg n7.0.2 visible square bounds [start, end) for every frame.
  // The endpoint pairs still exclude the top row and left column; only PTS 8
  // starts forwarding B unchanged. PTS 4 is entirely black.
  const bounds = [[0, 32], [0, 32], [1, 32], [9, 24], [16, 16],
    [9, 24], [1, 32], [1, 32], [0, 32], [0, 32]] as const;
  const expected = Buffer.concat(bounds.map(([start, end], frame) => {
    const source = frame < 5 ? first : second;
    const offset = (frame < 5 ? frame : frame - 2) * frameBytes;
    return source.subarray(offset, offset + frameBytes).map((value, i) => {
      const x = i % 32, y = Math.floor(i / 32) % 32;
      return x >= start && x < end && y >= start && y < end ? value : 0;
    });
  }));
  await checkTransition(first, second, "gbrp", "32x32", "rectcrop", "0.5", expected);
});

async function checkTransition(first: Buffer, second: Buffer, format: string, size: string,
  transition: string, offset: string, expected: Buffer) {
  const fs = createMemoryFuseFileSystem();
  const errors: Uint8Array[] = [];
  const options = ["-f", "rawvideo", "-pixel_format", format, "-video_size", size, "-framerate", "4"];
  try {
    await writeFuseFile(fs, "/a.raw", first);
    await writeFuseFile(fs, "/b.raw", second);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-y", ...options, "-i", "/a.raw", ...options, "-i", "/b.raw",
        "-filter_complex", `[0:v][1:v]xfade=transition=${transition}:duration=1:offset=${offset}[out]`,
        "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", format, "-bitexact", "-f", "rawvideo", "/out.raw"],
      fs, cwd: "/", env: {}, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(bytes.slice()); } }
    });
    assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
    assert.equal(Buffer.concat(errors).toString(), "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out.raw")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a.raw")), first);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b.raw")), second);
  } finally {
    await fs.destroy();
  }
}
