import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import references from "./fixtures/ffmpeg-bilinear-rgba.json" with { type: "json" };

// Two opaque 8x6 RGBA frames. Recorded FFmpeg 7.0.2 scalar and default CPU
// outputs agree exactly, including packed RGB conversion and filter rounding.
const input = Buffer.from(Array.from({ length: 2 * 8 * 6 }, (_, i) => {
  const frame = Math.floor(i / 48), x = i % 8, y = Math.floor(i % 48 / 8);
  return [20 + 17 * x + 11 * frame, 30 + 31 * y, 40 + 13 * (x + y), 255];
}).flat());

for (const { width, height, expectedHex } of [
  ...references, { width: 8, height: 6, expectedHex: input.toString("hex") }
]) {
  test(`bundled bilinear RGBA scaling preserves native pixels at ${width}x${height}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in.rgba", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg",
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba", "-video_size", "8x6",
        "-framerate", "4", "-i", "/in.rgba", "-vf", `scale=${width}:${height}:flags=bilinear`,
        "-fps_mode", "passthrough", "-pix_fmt", "rgba", "-bitexact", "-f", "rawvideo", "/out.rgba"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() { assert.fail("unexpected stdout"); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out.rgba"));
    assert.equal(output.length, width * height * 4 * 2);
    assert.deepEqual(output, Buffer.from(expectedHex, "hex"));
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.rgba")), input);
    assert.ok(checks > 1);
    assert.ok(peak >= 512 * 1024 * 1024 && peak <= 514 * 1024 * 1024);
    assert.equal(reserved, 0);
  });
}
