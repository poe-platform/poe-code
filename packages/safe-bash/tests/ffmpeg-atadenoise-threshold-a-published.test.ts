import assert from "node:assert/strict";
import { test } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-atadenoise-threshold-a.json" with { type: "json" };

// FFmpeg 7.0.2 recordings: twelve 16x16 YUV444P frames, all planes enabled.
// The two independent threshold pairs share the same 0.1 baseline.
test("bundled atadenoise applies independent chroma A thresholds with all planes enabled", async t => {
  const input = inflateSync(Buffer.from(fixture.inputDeflate, "base64"));
  const outputs: Buffer[] = [];
  for (const recording of fixture.outputs) {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", input);
    let stderr = "", reserved = 0, peak = 0, checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "rawvideo", "-pixel_format", "yuv444p",
        "-video_size", "16x16", "-framerate", "4", "-i", "/in", "-vf", recording.filter,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv444p", "-bitexact", "-f", "rawvideo", "/out"],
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
    assert.equal(output.length, 12 * 3 * 16 * 16);
    assert.deepEqual(output, inflateSync(Buffer.from(recording.outputDeflate, "base64")), recording.filter);
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), input);
    assert.ok(checks > 1);
    assert.equal(peak, 512 * 1024 * 1024 + 2 * 65536);
    assert.equal(reserved, 0);
    outputs.push(output);
  }
  for (const plane of [1, 2]) {
    const changes = [0, 0, 0];
    for (const [index, value] of outputs[plane]!.entries()) {
      if (value !== outputs[0]![index]) changes[Math.floor(index / 256) % 3]!++;
    }
    assert.deepEqual(changes, plane === 1 ? [0, 2816, 0] : [0, 0, 2816]);
  }
});

test("bundled atadenoise stops temporal processing on budget failure and releases memory", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  await writeFuseFile(fs, "/in", inflateSync(Buffer.from(fixture.inputDeflate, "base64")));
  const reason = new Error("stop atadenoise CPU budget");
  let reserved = 0, writes = 0;
  await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
    command: "ffmpeg", args: ["-v", "error", "-stream_loop", "-1", "-f", "rawvideo",
      "-pixel_format", "yuv444p", "-video_size", "16x16", "-framerate", "4", "-i", "/in",
      "-vf", fixture.outputs[1]!.filter, "-fps_mode", "passthrough", "-pix_fmt", "yuv444p",
      "-flush_packets", "1", "-f", "rawvideo", "pipe:1"],
    fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
    stdin: (async function* () {})(),
    stdout: { async write(bytes) {
      assert.equal(bytes.length, 3 * 16 * 16);
      assert.ok(reserved > 0);
      writes++;
    } },
    stderr: { async write() {} },
    checkBudget() { if (writes > 0) throw reason; },
    memoryBudget: { reserve(bytes) { reserved += bytes; return () => { reserved -= bytes; }; } }
  })), error => error === reason);
  assert.equal(writes, 1);
  assert.equal(reserved, 0);
});
