import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg matches paired grayscale midequalizer output", async () => {
  const fs = createMemoryFuseFileSystem();
  let reserved = 0;
  try {
    for (const [path, x, y, t] of [["/in", 13, 29, 37], ["/in2", 61, 17, 43]] as const) {
      const input = Uint8Array.from({ length: 64 * 32 * 4 }, (_, i) =>
        (x * (i % 64) + y * (Math.floor(i / 64) % 32) + t * Math.floor(i / 2048)) % 256);
      await writeFuseFile(fs, path, input);
    }
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info",
        ...["/in", "/in2"].flatMap(path => ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "64x32",
          "-framerate", "4", "-i", path]),
        "-filter_complex", "[0:v][1:v]midequalizer[out]", "-map", "[out]", "-fps_mode", "passthrough",
        "-pix_fmt", "gray", "-bitexact", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, 8192);
    // Recorded FFmpeg 7.0.2 output for four 64x32 frames at 4 fps.
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "10f49901b9b55efd5cdb940da45e0b35fff8fc69b54f7f9d4f8b10f3fb3e4f9a");
    assert.equal(reserved, 0);
  } finally {
    await fs.destroy();
  }
});
