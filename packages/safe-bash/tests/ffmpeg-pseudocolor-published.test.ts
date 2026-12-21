import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 reference: Y is unchanged, U becomes 0 and V becomes 255.
for (const [width, height, frames] of [[8, 6, 4], [32, 24, 4], [32, 24, 12]] as const) {
  test(`bundled pseudocolor maps explicit YUV components for ${width}x${height}/${frames}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const planeSize = width * height;
    const input = Buffer.alloc(planeSize * 3 * frames);
    const expected = Buffer.alloc(input.length);
    for (let frame = 0; frame < frames; frame++) {
      const start = frame * planeSize * 3;
      for (let y = 0; y < height; y++) {
        for (let x = 0; x < width; x++) {
          input[start + y * width + x] = expected[start + y * width + x] =
            (13 * x + 29 * y + 37 * frame) % 256;
        }
      }
      input.fill(96, start + planeSize, start + 2 * planeSize);
      input.fill(160, start + 2 * planeSize, start + 3 * planeSize);
      expected.fill(255, start + 2 * planeSize, start + 3 * planeSize);
    }
    await writeFuseFile(fs, "/in", input);
    for (const filter of ["null", "pseudocolor=index=0:c0=val:c1=0:c2=255"]) {
      let stderr = "";
      let reserved = 0;
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-y", "-f", "rawvideo", "-pixel_format", "yuv444p",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
          "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), filter === "null" ? input : expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.equal(reserved, 0);
    }
  });
}
