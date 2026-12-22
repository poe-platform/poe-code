import assert from "node:assert/strict";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";

test("bundled ffmpeg reports per-stage benchmark times and preserves raw frames", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  // FFmpeg 7.0.2 recording: two identical 8x8 yuv420p frames pass through unchanged.
  const input = Uint8Array.from({ length: 192 }, (_, i) => i % 96);
  await writeFuseFile(fs, "/in", input);
  let stderr = "";
  const result = await createFfmpegCommand().execute({
    command: "ffmpeg",
    args: ["-y", "-benchmark_all", "-f", "rawvideo", "-video_size", "8x8", "-pixel_format", "yuv420p",
      "-framerate", "2", "-i", "/in", "-f", "rawvideo", "/out"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) { assert.equal(bytes.length, 0); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/out"), input);
  const records = stderr.split("\n").filter(line => line.startsWith("bench:"))
    .map(line => line.split(" ").filter(Boolean));
  // Native versions differ in flush calls and coalesce identical timing lines.
  assert.ok(records.some(fields => fields[7] === "decode_video" && fields[8] === "0:0"), stderr);
  assert.ok(records.some(fields => fields[7] === "encode_video" && fields[8] === "0.0"), stderr);
  for (const fields of records) {
    assert.deepEqual([fields[2], fields[4], fields[6]], ["user", "sys", "real"]);
    for (const field of [fields[1], fields[3], fields[5]]) {
      const value = Number(field);
      assert.ok(Number.isSafeInteger(value) && value >= 0, fields.join(" "));
    }
  }
});
