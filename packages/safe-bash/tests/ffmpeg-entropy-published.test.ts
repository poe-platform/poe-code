import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import cases from "./fixtures/ffmpeg-entropy.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 results, with the moving rectangles recreated in memory.
for (const { width, height, frames, sha256, diagnostics } of cases) {
  test(`bundled ffmpeg preserves ${width}x${height}/${frames} gray frames and entropy diagnostics`, async () => {
    const input = Buffer.alloc(width * height * frames);
    for (let n = 0; n < frames; n++) {
      for (let y = 4; y < height - 4; y++) {
        input.fill(200, n * width * height + y * width + 4 + n, n * width * height + y * width + width - 4);
      }
    }
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", `${width}x${height}`, "-framerate", "4", "-i", "/in", "-vf", "entropy,metadata=mode=print",
          "-fps_mode", "passthrough", "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      assert.equal(result.exitCode, 0, stderr);
      const output = await readFuseFile(fs, "/out");
      assert.deepEqual(Buffer.from(output), input);
      assert.equal(createHash("sha256").update(output).digest("hex"), sha256);
      assert.deepEqual(stderr.split("\n").filter(line => line.includes("[Parsed_metadata_")).map(line => line.slice(line.indexOf("] ") + 2)), diagnostics);
      assert.equal(reserved, 0);
    } finally {
      await fs.destroy();
    }
  });
}

for (const failure of ["diagnostic limit", "cancellation"] as const) {
  test(`bundled entropy releases memory after ${failure}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const controller = new AbortController();
    const reason = new Error("stop entropy");
    let reserved = 0, records = 0, checks = 0;
    let stderr = "";
    try {
      await writeFuseFile(fs, "/in", new Uint8Array(4 * 128).fill(200));
      const execution = createFfmpegCommand(failure === "diagnostic limit" ? { limits: { maxOutputBytes: 2048 } } : {}).execute({
        command: "ffmpeg", args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pixel_format", "gray",
          "-video_size", "2x2", "-framerate", "4", "-i", "/in", "-vf", "entropy,metadata=mode=print", "-f", "null", "-"],
        fs, cwd: "/", env: {}, signal: controller.signal,
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) {
          const text = new TextDecoder().decode(bytes);
          stderr += text;
          if (text.includes("[Parsed_metadata_")) {
            records++;
            if (failure === "cancellation") controller.abort(reason);
          }
        } },
        checkBudget() { checks++; },
        memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
      });
      if (failure === "cancellation") await assert.rejects(Promise.resolve(execution), error => error === reason);
      else {
        assert.notEqual((await execution).exitCode, 0);
        assert.ok(stderr.includes("output limit exceeded"), stderr);
      }
      assert.ok(records > 0 && records < 128, `processed ${records} records`);
      assert.ok(checks > 1);
      assert.equal(reserved, 0);
    } finally {
      await fs.destroy();
    }
  });
}
