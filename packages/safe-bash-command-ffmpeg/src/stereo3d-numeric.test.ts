import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./stereo3d-numeric.json" with { type: "json" };

// FFmpeg 5.1.4 recordings: three 4x4 frames, 4 fps, explicit square pixels.
for (const { pixelFormat, eye, inputHex, expectedHex, packets } of reference) {
  for (const input of ["sbsl", "18"]) {
    for (const output of [eye, eye === "ml" ? "14" : "15"]) {
      for (const format of ["rawvideo", "framecrc"]) {
        it(`stereo3d ${input}:${output} preserves ${pixelFormat} samples and timing in ${format}`, async () => {
          const volume = Volume.fromJSON({ "/in": Buffer.from(inputHex, "hex") });
          let stderr = "";
          const result = await executeWithVolume(createFfmpegCommand({ limits: {
            maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
            maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
          } }), {
            command: "ffmpeg",
            args: ["-hide_banner", "-nostats", "-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat,
              "-s", "4x4", "-r", "4", "-i", "/in", "-vf", `setsar=1,stereo3d=in=${input}:out=${output}`,
              "-fps_mode", "passthrough", "-pix_fmt", pixelFormat, "-f", format, "/out"],
            cwd: "/", env: {}, signal: new AbortController().signal,
            stdin: (async function* () {})(), stdout: { async write() {} },
            stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
          }, volume);
          assert.equal(result.exitCode, 0, stderr);
          const actual = volume.readFileSync("/out") as Buffer;
          if (format === "rawvideo") {
            assert.deepEqual(actual, Buffer.from(expectedHex, "hex"));
          } else {
            const lines = actual.toString().trim().split("\n");
            for (const header of ["#dimensions 0: 2x4", "#tb 0: 1/4", "#sar 0: 1/1"]) {
              assert.ok(lines.includes(header), actual.toString());
            }
            assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)), packets);
          }
        });
      }
    }
  }
}

for (const cancel of [false, true]) {
  it(`numeric stereo3d preserves output on ${cancel ? "cancellation" : "memory exhaustion"}`, async t => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(reference[0]!.inputHex, "hex"), "/out": "keep" });
    const controller = new AbortController();
    const reason = new Error("cancel numeric stereo3d");
    const recordFrame = MediaBudgetTracker.prototype.recordFrame;
    if (cancel) {
      t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
        recordFrame.call(this, width, height);
        if (width === 2 && height === 4) controller.abort(reason);
      });
    }
    let stderr = "";
    const execution = executeWithVolume(createFfmpegCommand({ limits: { maxMemoryBytes: cancel ? 65536 : 700 } }), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4", "-r", "4",
        "-i", "/in", "-vf", "stereo3d=18:14", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: controller.signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    if (cancel) await assert.rejects(execution, reason);
    else {
      assert.equal((await execution).exitCode, 1, stderr);
      assert.ok(stderr.includes("maxMemoryBytes"), stderr);
    }
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  });
}

for (const filter of ["stereo3d=18:14", "stereo3d=18:out=15", "stereo3d=out=14",
  "stereo3d=in=-1:out=14", "stereo3d=in=33:out=14", "stereo3d=in=18.5:out=14",
  "stereo3d=in=18:out=-1", "stereo3d=in=18:out=33", "stereo3d=in=18:out=14.5",
  "stereo3d=in=18:out=NaN", "stereo3d=in=18:out=Infinity", "stereo3d=in=:out=14"]) {
  it(`${filter} accepts valid positional modes and rejects invalid enum values atomically`, async () => {
    const valid = ["stereo3d=18:14", "stereo3d=18:out=15", "stereo3d=out=14"].includes(filter);
    const volume = Volume.fromJSON({ "/in": Buffer.from(reference[0]!.inputHex, "hex"), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg",
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4", "-r", "4",
        "-i", "/in", "-vf", filter, "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, valid ? 0 : 1, stderr);
    if (valid) {
      assert.deepEqual(volume.readFileSync("/out"), Buffer.from(reference[filter.endsWith("15") ? 1 : 0]!.expectedHex, "hex"));
    } else {
      assert.ok(stderr.includes("stereo3d:"), stderr);
      assert.equal(volume.readFileSync("/out", "utf8"), "keep");
    }
  });
}
