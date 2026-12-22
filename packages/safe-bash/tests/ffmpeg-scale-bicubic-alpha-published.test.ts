import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import reference from "./fixtures/ffmpeg-scale-bicubic-alpha.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output agrees with default CPU flags and -cpuflags 0.
for (const [filter, format] of [
  ["scale=16:16", "rgba"], ["scale=20:20", "rgba"],
  ["scale=20:20:flags=bicubic", "rgba"], ["scale=20:20", "rgb24"]
] as const) {
  test(`bundled FFmpeg preserves bicubic alpha and color for ${filter} to ${format}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const input = Buffer.from(reference.inputHex, "hex");
    await writeFuseFile(fs, "/in", input);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "rgba",
        "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", filter,
        "-pix_fmt", format, "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    const output = Buffer.from(await readFuseFile(fs, "/out"));
    const expected = filter === "scale=16:16" ? input
      : Buffer.from(format === "rgba" ? reference.rgbaHex : reference.rgbHex, "hex");
    assert.equal(output.length, expected.length);
    if (format === "rgba") {
      assert.deepEqual(output.filter((_, i) => i % 4 === 3), expected.filter((_, i) => i % 4 === 3), "alpha");
      assert.deepEqual(output.filter((_, i) => i % 4 !== 3), expected.filter((_, i) => i % 4 !== 3), "color");
    } else assert.deepEqual(output, expected);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(peak > input.length, "accounts for runtime and output memory");
    assert.ok(checks > 1, "checks the execution budget");
    assert.equal(reserved, 0, "releases runtime memory");
  });
}
