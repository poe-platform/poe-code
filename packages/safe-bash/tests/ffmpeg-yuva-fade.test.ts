import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg fades 8-bit YUVA luma to zero while preserving alpha", async () => {
  const fs = createMemoryFuseFileSystem();
  const input = Buffer.alloc(6 * 4 * 8 * 8);
  for (let frame = 0; frame < 6; frame++) {
    for (let plane = 0; plane < 4; plane++) {
      for (let y = 0; y < 8; y++) {
        for (let x = 0; x < 8; x++) {
          input[frame * 256 + plane * 64 + y * 8 + x] = (7 * x + 11 * y + 19 * frame + 47 * plane) % 256;
        }
      }
    }
  }
  let stderr = "";
  try {
    await writeFuseFile(fs, "/in", input);
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuva444p",
        "-video_size", "8x8", "-framerate", "4", "-i", "/in", "-vf", "fade=t=out:s=1:n=2",
        "-fps_mode", "passthrough", "-pix_fmt", "yuva444p", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, input.length);
    assert.deepEqual(output.subarray(0, 512), input.subarray(0, 512));
    assert.equal(output[512], 19);
    for (let frame = 0; frame < 6; frame++) {
      const start = frame * 256;
      assert.deepEqual(output.subarray(start + 192, start + 256), input.subarray(start + 192, start + 256));
      if (frame >= 3) assert.deepEqual(output.subarray(start, start + 64), Buffer.alloc(64));
    }
    // Complete six-frame output recorded with FFmpeg 7.0.2, including U and V.
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "aa190498d153fd14bad2a3989960364d13fd5817adc37250b77cac76f8964e29");
  } finally { await fs.destroy(); }
});
