import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createFfmpegCommand, createFfprobeCommand } from "../../src/commands/ffmpeg/index.js";

// Recorded FFmpeg WASM 5.1.4: RGB testsrc at 120x90, 15 fps, 1 s
// selects H.264 yuv444p even when both dimensions are even.
test("bundled ffmpeg preserves RGB testsrc chroma and honors explicit 4:2:0", async t => {
  const fs = createMemoryFuseFileSystem();
  t.after(() => fs.destroy());
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const context = { command: "ffmpeg", fs, cwd: "/", env: {},
    stdin: (async function* () {})(), signal: AbortSignal.timeout(10000),
    stdout: { async write(bytes: Uint8Array) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes: Uint8Array) { stderr.push(bytes.slice()); } } };
  const encoded = await createFfmpegCommand().execute({ ...context,
    args: ["-v", "error", "-f", "lavfi", "-i", "testsrc=size=120x90:rate=15:duration=1",
      "/raw.mp4", "-pix_fmt", "yuv420p", "/explicit.mp4", "-vf", "format=yuv420p", "/filtered.mp4"] });
  assert.equal(encoded.exitCode, 0, Buffer.concat(stderr).toString());
  for (const [path, pix_fmt] of [["/raw.mp4", "yuv444p"], ["/explicit.mp4", "yuv420p"], ["/filtered.mp4", "yuv420p"]] as const) {
    stdout.length = 0;
    const probe = await createFfprobeCommand().execute({ ...context, command: "ffprobe",
      args: ["-show_entries", "stream=codec_name,width,height,pix_fmt:frame=width,height,pix_fmt", "-of", "json", path] });
    assert.equal(probe.exitCode, 0, Buffer.concat(stderr).toString());
    const { streams, frames } = JSON.parse(Buffer.concat(stdout).toString());
    assert.deepEqual(streams, [{ codec_name: "h264", width: 120, height: 90, pix_fmt }]);
    assert.equal(frames.length, 15);
    for (const frame of frames) {
      assert.equal(frame.width, 120);
      assert.equal(frame.height, 90);
      assert.equal(frame.pix_fmt, pix_fmt);
    }
  }
});

for (const budget of ["CPU", "memory"]) {
  test(`automatic RGB H.264 encoding honors the caller's ${budget} budget`, async t => {
    const fs = createMemoryFuseFileSystem();
    t.after(() => fs.destroy());
    await writeFuseFile(fs, "/raw.mp4", new TextEncoder().encode("KEEP"));
    const reason = new Error(`${budget} budget exhausted`);
    await assert.rejects(Promise.resolve(createFfmpegCommand().execute({
      command: "ffmpeg", fs, cwd: "/", env: {}, signal: AbortSignal.timeout(10000),
      args: ["-v", "error", "-y", "-f", "lavfi", "-i", "testsrc=size=120x90:rate=15:duration=1", "/raw.mp4"],
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      ...(budget === "CPU" ? { checkBudget() { throw reason; } }
        : { memoryBudget: { reserve() { throw reason; } } })
    })), error => error === reason);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/raw.mp4")), "KEEP");
  });
}
