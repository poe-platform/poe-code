import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg keeps the radial mask through both zero-progress frames", async () => {
  const frameBytes = 32 * 32 * 3;
  const first = Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => (19 * i + 11) % 256));
  const second = Buffer.from(Array.from({ length: frameBytes * 8 }, (_, i) => (13 * i + 95) % 256));
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/in", first);
    await writeFuseFile(fs, "/clean", second);
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs,
      args: ["-v", "error", ...["/in", "/clean"].flatMap(path => [
        "-f", "rawvideo", "-pixel_format", "gbrp", "-video_size", "32x32", "-framerate", "4", "-i", path
      ]), "-filter_complex", "[0:v][1:v]xfade=duration=1:offset=0.5:transition=radial[out]",
      "-map", "[out]", "-vsync", "0", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    assert.equal(output.length, 10 * frameBytes);
    // Recorded upstream FFmpeg output: the signed radial angle leaves this
    // pixel inside the smoothstep ramp at P=0, before forwarding clip B.
    for (const pts of [6, 7, 8, 9]) {
      for (let plane = 0; plane < 3; plane++) {
        assert.equal(output[pts * frameBytes + plane * 1024 + 32 + 14], pts < 8 ? 179 : 181,
          `PTS ${pts}, plane ${plane}, x=14, y=1`);
      }
    }
    // All ten recorded GBRP frames, including the transition and forwarded tail.
    assert.equal(createHash("sha256").update(output).digest("hex"),
      "5067b9e67f21b78e0b6eb22c8e5e43ed84b6a1a784905e3d8f6cce70b87c18f0");
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), first);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/clean")), second);
  } finally { await fs.destroy(); }
});
