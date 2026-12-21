import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Four 8x8 RGB24 frames at 4 fps. FFmpeg 7.0.2 matches this endpoint model:
// scale=2 retains saturated colors under white and produces black under black.
// This does not claim fractional multiplication or unequal-length framesync parity.
const input = Buffer.alloc(4 * 8 * 8 * 3);
const mask = Buffer.alloc(input.length);
const expected = Buffer.alloc(input.length);
const palette = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
for (let frame = 0; frame < 4; frame++) {
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const index = (frame * 64 + y * 8 + x) * 3;
      const color = palette[(x + y + frame) % 4]!;
      const white = (x + y + frame) % 2 === 1;
      input.set(color, index);
      mask.fill(white ? 255 : 0, index, index + 3);
      if (white) expected.set(color, index);
    }
  }
}

for (const filter of ["null", "multiply"]) {
  test(`bundled ffmpeg preserves RGB endpoint bytes through ${filter}`, async () => {
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/in", input);
      await writeFuseFile(fs, "/in2", mask);
      const raw = ["-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "8x8", "-framerate", "4"];
      const errors: Uint8Array[] = [];
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        args: ["-v", "info", ...raw, "-i", "/in",
          ...(filter === "null" ? ["-vf", "null"] : [...raw, "-i", "/in2",
            "-filter_complex", "[0:v][1:v]multiply=scale=2:offset=0[out]", "-map", "[out]"]),
          "-fps_mode", "passthrough", "-pix_fmt", "rgb24", "-bitexact", "-f", "rawvideo", "/out"],
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { errors.push(bytes.slice()); } }
      });
      assert.equal(result.exitCode, 0, Buffer.concat(errors).toString());
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), filter === "null" ? input : expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in2")), mask);
    } finally {
      await fs.destroy();
    }
  });
}
