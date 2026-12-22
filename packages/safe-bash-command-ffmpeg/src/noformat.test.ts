import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { it } from "node:test";
import { Volume } from "memfs";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/noformat.json" with { type: "json" };

// Recorded FFmpeg 7.0.2 output: four/eight frames, including nonzero low sample bits.
for (const entry of cases) {
  it(`matches native ${entry.name}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(entry.input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: entry.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(stderr, "");
    const output = volume.readFileSync("/out");
    assert.equal(createHash("sha256").update(output).digest("hex"), entry.sha256);
    assert.deepEqual(output, Buffer.from(entry.input, "hex"));
  });
}

for (const [filter, expected] of [
  ["noformat=rgb24,showinfo", "gray"],
  ["noformat=pix_fmts=gray|gray16le|gray16be|ya8,showinfo", "rgb24"],
  ["noformat=pix_fmts=gray8,showinfo", "gray16le"],
  ["noformat=pix_fmts=rgb24,loop=loop=-1:size=1,noformat=rgb24", ""],
  ["loop=loop=-1:size=1,noformat=rgb24,trim=end_frame=1,showinfo", "gray"]
] as const) {
  it(`negotiates ${filter}`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from([0, 64, 128, 255]) });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2", "-framerate", "4", "-i", "/in",
        "-vf", filter, "-frames:v", "1", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    if (expected) assert.ok(stderr.includes(`fmt:${expected}`), stderr);
  });
}

for (const filter of ["noformat=pix_fmts=", "noformat=pix_fmts=invalid", "noformat=unknown=gray",
  "noformat=monob|pal8|rgba|bgra|argb|abgr|rgb24|bgr24|gbrp|gbrap|gray|ya8|rgba64be|rgba64le|rgb48be|rgb48le|gray16be|gray16le|yuv420p|yuv422p|yuv444p|yuv444p10le|yuva444p"]) {
  it(`rejects ${filter} without writing output`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from([0, 64, 128, 255]), "/out": "KEEP" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", "2x2", "-i", "/in",
        "-vf", filter, "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("noformat:"), stderr);
    assert.equal(volume.readFileSync("/out").toString(), "KEEP");
  });
}

it("keeps allowed gray16 samples and timing without extra retained pixel storage", async () => {
  const entry = cases[1]!;
  const peaks: number[] = [];
  for (const filter of ["null,showinfo", "noformat=rgb24,showinfo"]) {
    const volume = Volume.fromJSON({ "/in": Buffer.from(entry.input, "hex") });
    const args = [...entry.args];
    args[args.indexOf("error")] = "info";
    args[args.indexOf("-vf") + 1] = filter;
    let reserved = 0, peak = 0, stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      memoryBudget: { reserve(bytes) {
        reserved += bytes;
        peak = Math.max(peak, reserved);
        return () => { reserved -= bytes; };
      } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(reserved, 0);
    peaks.push(peak);
    for (const [frame, time] of [0, 0.25, 0.5, 0.75].entries()) {
      assert.ok(stderr.includes(`n:${frame} pts:${frame} pts_time:${time} duration:1 duration_time:0.25 fmt:gray16le`), stderr);
    }
  }
  assert.equal(peaks[1], peaks[0]);
});

it("converts an excluded gray16 byte order without losing low sample bits", async () => {
  const volume = Volume.fromJSON({ "/in": Buffer.from("3412cdab0100ffff", "hex") });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg",
    args: ["-f", "rawvideo", "-pixel_format", "gray16le", "-video_size", "2x2", "-i", "/in",
      "-vf", "noformat=gray16le,showinfo", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(stderr.includes("fmt:gray16be"), stderr);
  assert.equal(volume.readFileSync("/out").toString("hex"), "1234abcd0001ffff");
});

for (const cancel of [false, true]) {
  it(`honors ${cancel ? "cancellation" : "memory rejection"} before format conversion writes output`, async () => {
    const controller = new AbortController();
    const reason = new Error("conversion stopped");
    const volume = Volume.fromJSON({ "/in": Buffer.alloc(256 * 256 * 2, 17), "/out": "KEEP" });
    let stopped = false;
    const execution = executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pixel_format", "gray16le", "-video_size", "256x256", "-i", "/in",
        "-vf", "noformat=gray16le", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} },
      memoryBudget: { reserve(bytes) {
        // The endian conversion retains one native plane and frame metadata.
        if (bytes === 256 * 256 * 2 + 128) {
          stopped = true;
          if (cancel) controller.abort(reason);
          else throw reason;
        }
        return () => {};
      } }
    }, volume);
    await assert.rejects(execution, error => error === reason);
    assert.ok(stopped);
    assert.equal(volume.readFileSync("/out").toString(), "KEEP");
  });
}
