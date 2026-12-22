import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { gunzipSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// FFmpeg 7.0.2 recordings: three 16x16 gray16le frames, with an 8x8 tile at (4,4).
// Samples have distinct high and low bytes, exposing conversion through 8-bit RGBA.
const fixture = JSON.parse(gunzipSync(readFileSync(
  new URL("./fixtures/ffmpeg-feedback-gray16.json.gz", import.meta.url)
)).toString()) as { input: string; hflip: string; vflip: string };

for (const filter of ["null", "hflip", "vflip"] as const) {
  test(`bundled ffmpeg feedback ${filter} preserves gray16le samples inside and outside the tile`, async () => {
    const input = Buffer.from(fixture.input, "hex");
    const expected = Buffer.from(filter === "null" ? fixture.input : fixture[filter], "hex");
    const fs = createMemoryFuseFileSystem();
    let reserved = 0;
    let peak = 0;
    try {
      await writeFuseFile(fs, "/in", input);
      let stderr = "";
      const result = await createFfmpegCommand().execute({
        command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "gray16le",
          "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-filter_complex",
          `[0:v][back]feedback=x=4:y=4:w=8:h=8[out][tile];[tile]${filter}[back]`,
          "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", "gray16le", "-bitexact", "-f", "rawvideo", "/out"],
        fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
        stdin: (async function* () {})(), stdout: { async write() {} },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
        memoryBudget: {
          reserve(bytes) {
            reserved += bytes;
            peak = Math.max(peak, reserved);
            return () => { reserved -= bytes; };
          }
        }
      });
      assert.equal(result.exitCode, 0, stderr);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/out")), expected);
      assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
      assert.ok(peak > input.length + expected.length, "the native runtime must reserve memory");
      assert.equal(reserved, 0);
    } finally {
      await fs.destroy();
    }
  });
}
