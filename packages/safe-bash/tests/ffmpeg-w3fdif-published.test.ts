import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-w3fdif.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 outputs cover reconstructed rows and the final drained frame.
for (const { width, height, frames, filter, inputSha256, outputFrames, outputSha256 } of cases) {
  test(`bundled ffmpeg matches w3fdif bytes for ${width}x${height}/${frames}/${filter}`, async () => {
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
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", filter,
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

for (const stop of ["cancel", "budget"] as const) {
  test(`bundled w3fdif stops on ${stop} and releases its memory reservation`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error(`stop w3fdif: ${stop}`);
    let reserved = 0, outputBytes = 0;
    try {
      const result = createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "lavfi", "-i", "nullsrc=s=32x32:r=4,format=gray",
          "-vf", "w3fdif=filter=simple:mode=frame:parity=tff", "-fps_mode", "passthrough",
          "-pix_fmt", "gray", "-f", "rawvideo", "pipe:1"],
        fs, cwd: "/", env: {}, signal: AbortSignal.any([controller.signal, AbortSignal.timeout(10000)]),
        stdin: (async function* () {})(),
        stdout: { async write(bytes) {
          outputBytes += bytes.length;
          assert.ok(reserved > 0);
          if (stop === "cancel") controller.abort(reason);
        } },
        stderr: { async write() {} },
        checkBudget() { if (stop === "budget" && outputBytes > 0) throw reason; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      await assert.rejects(Promise.resolve(result), error => error === reason);
      assert.ok(outputBytes > 0);
      assert.equal(reserved, 0);
    } finally { await fs.destroy(); }
  });
}
