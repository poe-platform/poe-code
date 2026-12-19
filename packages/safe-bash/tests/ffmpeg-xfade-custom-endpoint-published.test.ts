import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg n7.0.2 vf_xfade.c renders both the duration endpoint and the first
// pair beyond it with P=0. With offset=0.5, duration=1 and 4 fps, those are
// PTS 6 and 7; B is forwarded starting at PTS 8.
for (const expression of ["A", "B", "X", "P*200"]) {
  test(`bundled custom xfade ${expression} evaluates both zero-progress GBRP frames`, async () => {
    const frameSize = 32 * 32 * 3;
    const first = Buffer.from(Array.from({ length: 8 * frameSize }, (_, i) => (19 * i + 11) % 256));
    const second = Buffer.from(Array.from({ length: 8 * frameSize }, (_, i) => (13 * i + 95) % 256));
    const expected = Buffer.concat(Array.from({ length: 10 }, (_, frame) => {
      if (frame < 2) return first.subarray(frame * frameSize, (frame + 1) * frameSize);
      const b = second.subarray((frame - 2) * frameSize, (frame - 1) * frameSize);
      if (frame >= 8 || expression === "B") return b;
      if (expression === "A") return first.subarray(frame * frameSize, (frame + 1) * frameSize);
      if (expression === "X") return Buffer.from(Array.from({ length: frameSize }, (_, i) => i % 32));
      return Buffer.alloc(frameSize, [200, 150, 100, 50, 0, 0][frame - 2]!);
    }));
    await checkTransition(first, second, "gbrp", "32x32", expression, expected);
  });
}

for (const input of ["a", "b"]) {
  for (const plane of [0, 1, 2, 3]) {
    for (const shifted of [false, true]) {
      const expression = `${input}${plane}(${shifted ? "X+1,Y-1" : "X,Y"})`;
      test(`bundled custom xfade ${expression} retains GBRAP lookup frames through PTS 7`, async () => {
        // Distinct frame, plane and pixel values expose stale frames, wrong
        // plane selection, coordinate clipping and premature B forwarding.
        const frames = [0, 1].map(source => Array.from({ length: 8 }, (_, frame) =>
          Buffer.from(Array.from({ length: 4 * 2 * 4 }, (_, i) =>
            (source * 97 + frame * 17 + Math.floor(i / 8) * 41 + i % 8 * 3) % 256))));
        const expected = Buffer.concat(Array.from({ length: 10 }, (_, frame) => {
          if (frame < 2) return frames[0]![frame]!;
          if (frame >= 8) return frames[1]![frame - 2]!;
          const source = input === "a" ? frames[0]![frame]! : frames[1]![frame - 2]!;
          return Buffer.from(Array.from({ length: 32 }, (_, i) => {
            const x = Math.min(3, i % 4 + (shifted ? 1 : 0));
            const y = Math.max(0, Math.floor(i % 8 / 4) - (shifted ? 1 : 0));
            return source[plane * 8 + y * 4 + x]!;
          }));
        }));
        await checkTransition(Buffer.concat(frames[0]!), Buffer.concat(frames[1]!),
          "gbrap", "4x2", expression, expected);
      });
    }
  }
}

async function checkTransition(first: Buffer, second: Buffer, format: string, size: string,
  expression: string, expected: Buffer) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/a", first);
    await writeFuseFile(fs, "/b", second);
    let stderr = "";
    const options = ["-f", "rawvideo", "-pixel_format", format, "-video_size", size, "-framerate", "4"];
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", ...options, "-i", "/a", ...options, "-i", "/b",
        "-filter_complex", `[0:v][1:v]xfade=duration=1:offset=0.5:transition=custom:expr='${expression}'[out]`,
        "-map", "[out]", "-vsync", "0", "-pix_fmt", format, "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/a")), first);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/b")), second);
  } finally { await fs.destroy(); }
}
