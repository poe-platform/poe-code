import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

const frames = Array.from({ length: 10 }, (_, frame) => Buffer.from(
  Array.from({ length: 16 * 16 * 3 }, (_, sample) => (frame * 31 + sample * 13) % 256)
));

// FFmpeg compares single-precision operands using (actual - expected) < FLT_EPSILON.
// Equality passes, including values that round to the same float.
for (const [actual, expected, keep] of [
  ["7", "8", true],
  ["7", "6", false],
  ["7", "7", true],
  ["7.0000001", "7", true],
  ["0.000000059604644775390625", "0", true],
  ["0.00000011920928955078125", "0", false],
  ["word", "8", false],
  ["7", "word", false]
] as const) {
  test(`bundled ffmpeg metadata less compares ${actual} to ${expected}`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.concat(frames));
    let stderr = "";
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-f", "rawvideo", "-pixel_format", "yuv444p", "-video_size", "16x16",
        "-framerate", "4", "-i", "/in", "-vf",
        `metadata=mode=add:key=audit:value=${actual},metadata=mode=select:key=audit:value=${expected}:function=less,metadata=mode=print:file=/tags`,
        "-vsync", "0", "-pix_fmt", "yuv444p", "-f", "framehash", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const lines = new TextDecoder().decode(await readFuseFile(fs, "/out")).trim().split("\n");
    assert.ok(lines.includes("#tb 0: 1/4"));
    const packets = lines.filter(line => !line.startsWith("#"))
      .map(line => line.split(",").map(field => field.trim()));
    assert.deepEqual(packets, keep ? frames.map((frame, index) => [
      "0", String(index), String(index), "1", String(frame.length),
      createHash("sha256").update(frame).digest("hex")
    ]) : []);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/tags")), keep
      ? frames.map((_, index) => `frame:${String(index).padEnd(5)}pts:${String(index).padEnd(7)} pts_time:${index / 4}\naudit=${actual}\n`).join("")
      : "");
  });
}
