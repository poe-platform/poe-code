import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

// Recorded FFmpeg 7.0.2 inputs: twelve lossless 16x16 YUV420 H.264 frames at
// 4 fps. Two 500/1000-second MOV edits select media times 16384 then 0 in a
// 16384 Hz track. The original pixels were authored independently of FFmpeg.
const fixtures: Record<string, string> = JSON.parse(readFileSync(
  new URL("./fixtures/ffmpeg-successive-edit-segments.json", import.meta.url), "utf8"));
const allFrames = Array.from({ length: 12 }, (_, index) => index);

async function decode(input: string, options: readonly string[], format = "rawvideo") {
  const fs = createMemoryFuseFileSystem();
  const bytes = inflateSync(Buffer.from(fixtures[input]!, "base64"));
  let stderr = "", reserved = 0, peak = 0, checks = 0;
  try {
    await writeFuseFile(fs, "/in.mp4", bytes);
    const result = await createFfmpegCommand({ limits: {
      maxInputBytes: bytes.length, maxOutputBytes: 8192, timeoutMs: 1000
    } }).execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-copyts", ...options, "-i", "/in.mp4", "-map", "0:v",
        "-fps_mode", "passthrough", "-f", format, "/out.dat"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
      checkBudget() { checks++; },
      memoryBudget: { reserve(count) {
        reserved += count;
        peak = Math.max(peak, reserved);
        return () => { reserved -= count; };
      } }
    });
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    assert.equal(reserved, 0);
    assert.ok(peak > 0);
    assert.ok(checks > 0);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in.mp4")), bytes);
    return Buffer.from(await readFuseFile(fs, "/out.dat"));
  } finally { await fs.destroy(); }
}

for (const [name, input, options, frames] of [
  ["default successive edits", "reordered-edits", [], [4, 5, 0, 1]],
  ["explicit successive edits", "reordered-edits", ["-advanced_editlist", "1"], [4, 5, 0, 1]],
  ["simple edit fallback", "reordered-edits", ["-advanced_editlist", "0"], allFrames],
  ["ignored edit list", "reordered-edits", ["-ignore_editlist", "1"], allFrames],
  ["unedited control", "intra", [], allFrames]
] as const) {
  test(`bundled FFmpeg preserves decoded H.264 pixels: ${name}`, async () => {
    const output = await decode(input, options);
    const expected = Buffer.concat(frames.map(frame =>
      Buffer.from(Array.from({ length: 384 }, (_, pixel) => (frame * 31 + pixel * 7) % 220 + 16))));
    assert.deepEqual(output, expected);
  });
}

test("bundled FFmpeg assigns successive MOV segments consecutive presentation timestamps", async () => {
  const output = (await decode("reordered-edits", [], "framecrc")).toString();
  assert.ok(output.includes("#tb 0: 1/4\n"), output);
  const rows = output.trim().split("\n").filter(line => !line.startsWith("#"))
    .map(line => line.split(",").map(field => field.trim()));
  assert.deepEqual(rows.map(row => row.slice(1, 5).map(Number)),
    [0, 1, 2, 3].map(pts => [pts, pts, 1, 384]));
});
