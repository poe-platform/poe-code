import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg WASM output, independently matched against n7 vf_xfade.c's
// float32 circle masks and ordered mix. Each digest covers all 9,216 GBRP bytes
// at PTS 3, 4 and 5 (progress 0.75, 0.5 and 0.25), excluding tail scheduling.
for (const [transition, digest] of [
  ["circleopen", "b1fa638b84c58751cf94451fcdb53f655fa1fc758940dd45272618f6a5c51311"],
  ["circleclose", "948c3c7e1d015f711fbbbcf3a96227cb3933cd65e5cd94c5ef55e87b805bd4c8"]
] as const) {
  test(`bundled ffmpeg ${transition} preserves float32 circle masks and mixing`, async () => {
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
        ]), "-filter_complex", `[0:v][1:v]xfade=duration=1:offset=0.5:transition=${transition}[out]`,
        "-map", "[out]", "-vsync", "0", "-pix_fmt", "gbrp", "-f", "rawvideo", "/out"],
        cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.equal(stderr, "");
      const output = Buffer.from(await readFuseFile(fs, "/out"));
      const interior = output.subarray(3 * frameBytes, 6 * frameBytes);
      assert.equal(interior.length, 9216);
      for (let plane = 0; plane < 3; plane++) {
        assert.equal(output[4 * frameBytes + plane * 1024 + 16 * 32 + 14], 20,
          `PTS 4, plane ${plane}, x=14, y=16`);
      }
      assert.equal(createHash("sha256").update(interior).digest("hex"), digest);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), first);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/clean")), second);
    } finally { await fs.destroy(); }
  });
}
