import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-repeatfields.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs cover previous even rows, current odd rows and the final frame.
for (const { width, height, frames, inputSha256, outputFrames, outputSha256 } of cases) {
  test(`bundled ffmpeg matches repeatfields bytes for ${width}x${height}/${frames}`, async () => {
    const input = new Uint8Array(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) {
        input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
      }
    }
    assert.equal(createHash("sha256").update(input).digest("hex"), inputSha256);
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", "repeatfields",
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.equal(output.length, width * height * outputFrames);
      assert.equal(createHash("sha256").update(output).digest("hex"), outputSha256);
      assert.deepEqual(await readFuseFile(fs, "/in"), input);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
