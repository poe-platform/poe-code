import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { test } from "node:test";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs";
import { createFfmpegCommand } from "../src/commands/ffmpeg/index.js";
import fixture from "./fixtures/ffmpeg-showinfo-sei.json" with { type: "json" };

// FFmpeg 7.0.2 reference payload and decoded sample hash. The two-frame fixture
// repeats the original encoded picture with its SEI NAL removed from frame one.
for (const [input, filter, timestamps, seiFrame, payload] of [
  [fixture.inputHex, "showinfo", [0], 0, fixture.hexLog],
  [fixture.inputHex, "showinfo=udu_sei_as_ascii=0", [0], 0, fixture.hexLog],
  [fixture.inputHex, "showinfo=udu_sei_as_ascii=1", [0], 0, fixture.asciiLog],
  [fixture.twoFramesHex, "showinfo", [0, 512], 0, fixture.hexLog],
  [fixture.twoFramesHex, "reverse,showinfo=udu_sei_as_ascii=1", [0, 512], 1, fixture.asciiLog],
  [fixture.twoFramesHex, "select=gt(n\\,0),showinfo", [512], -1, ""]
] as const) {
  test(`bundled ${filter} keeps H.264 user data on frame ${seiFrame} (${timestamps.length} frames)`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    const bytes = Buffer.from(input, "hex");
    await writeFuseFile(fs, "/in", bytes);
    let stderr = "";
    let reserved = 0;
    let peak = 0;
    let checks = 0;
    const result = await createFfmpegCommand().execute({
      command: "ffmpeg", args: ["-v", "info", "-f", "mp4", "-i", "/in", "-vf", filter,
        "-fps_mode", "passthrough", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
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
    const output = await readFuseFile(fs, "/out");
    assert.equal(output.length, 384 * timestamps.length);
    for (let offset = 0; offset < output.length; offset += 384) {
      assert.equal(createHash("sha256").update(output.subarray(offset, offset + 384)).digest("hex"), fixture.sha256);
    }
    const lines = stderr.split("\n");
    const frames = lines.filter(line => line.includes(" n:"));
    assert.deepEqual(frames.map(line => {
      const timing = line.match(/n:\s*(\d+)\s+pts:\s*(\d+)\s+pts_time:(\S+)\s+duration:\s*(\d+)\s+duration_time:(\S+)/);
      assert.ok(timing, line);
      return timing.slice(1).map(Number);
    }), timestamps.map((pts, n) => [n, pts, pts / 12800, 512, 0.04]));
    assert.deepEqual(lines.filter(line => line.includes("UUID=")).map(line => line.slice(line.indexOf("UUID="))),
      seiFrame < 0 ? [] : [`UUID=${fixture.uuid}`]);
    assert.deepEqual(lines.filter(line => line.includes("User Data=")).map(line => line.slice(line.indexOf("User Data="))),
      seiFrame < 0 ? [] : [payload]);
    if (seiFrame >= 0) {
      const position = lines.findIndex(line => line.includes("User Data="));
      assert.ok(position > lines.indexOf(frames[seiFrame]!), stderr);
      if (seiFrame + 1 < frames.length) assert.ok(position < lines.indexOf(frames[seiFrame + 1]!), stderr);
    }
    assert.deepEqual(Buffer.from(await readFuseFile(fs, "/in")), bytes);
    assert.ok(checks > timestamps.length, "checks the execution budget while processing frames");
    assert.ok(peak >= 512 * 1024 * 1024, "reserves the Wasm heap and diagnostic transport before execution");
    assert.equal(reserved, 0);
  });
}

for (const failure of ["output", "cpu", "memory"] as const) {
  test(`bundled showinfo enforces the ${failure} budget while reporting SEI`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/in", Buffer.from(fixture.inputHex, "hex"));
    let stderr = "";
    let reserved = 0;
    const rejection = new Error(`${failure} budget exhausted`);
    const execution = createFfmpegCommand({
      // The recorded header and UUID fit; the hex payload exceeds this limit.
      limits: failure === "output" ? { maxOutputBytes: 1600 } : {}
    }).execute({
      command: "ffmpeg", args: ["-hide_banner", "-nostats", "-v", "info", "-f", "mp4", "-i", "/in",
        "-vf", "showinfo", "-pix_fmt", "yuv420p", "-f", "rawvideo", "/out"],
      fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      checkBudget() {
        if (failure === "cpu" && stderr.includes("UUID=")) throw rejection;
      },
      memoryBudget: { reserve(bytes) {
        if (failure === "memory") throw rejection;
        reserved += bytes;
        return () => { reserved -= bytes; };
      } }
    });
    if (failure === "output") {
      assert.equal((await execution).exitCode, 1);
      const diagnostic = stderr.indexOf("ffmpeg: Media output limit exceeded");
      assert.ok(diagnostic >= 0, stderr);
      const admitted = stderr.slice(0, diagnostic);
      assert.ok(Buffer.byteLength(admitted) <= 1600, stderr);
      const payload = admitted.slice(admitted.indexOf("User Data="));
      assert.ok(payload.startsWith("User Data="), stderr);
      assert.ok(fixture.hexLog.startsWith(payload) && payload.length < fixture.hexLog.length, stderr);
    } else {
      await assert.rejects(async () => execution, error => error === rejection);
    }
    if (failure === "memory") assert.equal(stderr, "");
    else assert.ok(stderr.includes(`UUID=${fixture.uuid}`), stderr);
    if (failure !== "output") assert.ok(!stderr.includes("User Data="), stderr);
    assert.equal(reserved, 0, "releases runtime and transport memory on failure");
  });
}
