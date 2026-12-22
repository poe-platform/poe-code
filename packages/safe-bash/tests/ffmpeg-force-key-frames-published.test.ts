import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand, createFfprobeCommand } from "../src/commands/ffmpeg/index.js";

const input = readFileSync(new URL("./fixtures/ffmpeg-force-key-frames.yuv", import.meta.url));

// Recorded FFmpeg 7.0.2 / independent FFprobe decoding: eight 16x16 YUV420P
// frames at 5 fps, libx264 defaults, Matroska output. Compare decoded keyframes,
// not encoder-specific H.264 bytes. Timestamp cases retain list-mode coverage.
for (const [value, keys] of [
  ["expr:eq(n,2)", [0, 2]],
  ["expr:eq(n,4)", [0, 4]],
  ["0.4", [0, 2]],
  ["0.4,0.8", [0, 2, 4]]
] as const) {
  test(`bundled ffmpeg forces H.264 keyframes: ${value}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stdout = "", stderr = "", reserved = 0, peak = 0, checks = 0;
    const context = { fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(),
      stdout: { async write(bytes: Uint8Array) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes: number) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } } };
    const encoded = await createFfmpegCommand().execute({ ...context, command: "ffmpeg",
      args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv420p",
        "-video_size", "16x16", "-framerate", "5", "-i", "/in", "-c:v", "libx264",
        "-force_key_frames", value, "-pix_fmt", "yuv420p", "-bitexact", "-f", "matroska", "/out"] });
    assert.equal(encoded.exitCode, 0, stderr);
    assert.ok(checks > 0);
    assert.ok(peak > 0);
    assert.equal(reserved, 0);
    const probed = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-select_streams", "v:0", "-show_frames", "-show_entries", "frame=key_frame",
        "-of", "json", "/out"] });
    assert.equal(probed.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    const frames = JSON.parse(stdout).frames as { key_frame: number }[];
    assert.equal(frames.length, 8);
    assert.deepEqual(frames.flatMap((frame, index) => frame.key_frame ? [index] : []), keys);
  });
}
