import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./stereo3d-alternating-spatial.json" with { type: "json" };

// Recorded FFmpeg 5.1.4 samples and packets, checked against n7.0.2 stereo3d.
for (const { pixelFormat, input, outputs } of reference) {
  for (const { conversion, samples, packets } of outputs) {
    for (const format of ["rawvideo", "framecrc"]) {
      it(`packs ${pixelFormat} ${conversion} into ${format} with pair timing and SAR`, async () => {
        const volume = Volume.fromJSON({ "/in": Buffer.from(input, "hex") });
        let stderr = "";
        const result = await executeWithVolume(createFfmpegCommand({ limits: {
          maxCpuMs: 1000, maxMemoryBytes: 65536, maxFrames: 32, maxPixelsPerFrame: 64,
          maxInputBytes: 4096, maxOutputBytes: 4096, maxDurationSeconds: 4
        } }), {
          command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
          args: ["-v", "info", "-f", "rawvideo", "-pix_fmt", pixelFormat, "-s", "4x4", "-r", "4",
            "-i", "/in", "-vf", `setsar=1,stereo3d=${conversion},showinfo=0`, "-fps_mode", "passthrough",
            "-pix_fmt", pixelFormat, "-f", format, "/out"],
          stdin: (async function* () {})(), stdout: { async write() {} },
          stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
        }, volume);
        assert.equal(result.exitCode, 0, stderr);
        assert.ok(stderr.includes("config in time_base: 1/2, frame_rate: 2/1"), stderr);
        const output = volume.readFileSync("/out") as Buffer;
        if (format === "rawvideo") assert.deepEqual(output, Buffer.from(samples, "hex"));
        else {
          const lines = output.toString().trim().split("\n");
          assert.ok(lines.includes(`#dimensions 0: ${conversion.includes("out=sbs") ? "8x4" : "4x8"}`), output.toString());
          assert.ok(lines.includes("#tb 0: 1/2"), output.toString());
          assert.ok(lines.includes("#sar 0: 1/1"), output.toString());
          assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
            packets.map(packet => [0, ...packet]));
        }
      });
    }
  }
}

for (const limits of [{ maxMemoryBytes: 700 }, { maxPixelsPerFrame: 31 }]) {
  it(`bounds pair packing by ${Object.keys(limits)[0]} without replacing output`, async () => {
    const volume = Volume.fromJSON({ "/in": Buffer.from(reference[0]!.input, "hex"), "/out": "keep" });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand({ limits }), {
      command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
      args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4", "-r", "4",
        "-i", "/in", "-vf", "stereo3d=al:sbsl", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 1, stderr);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(volume.readFileSync("/out", "utf8"), "keep");
  });
}

it("packs odd-sized eyes, drops an unpaired tail and preserves non-square SAR", async () => {
  const volume = Volume.fromJSON({ "/in": Buffer.from(Array.from({ length: 27 }, (_, index) => index)) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", cwd: "/", env: {}, signal: new AbortController().signal,
    args: ["-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "3x1", "-r", "4",
      "-i", "/in", "-vf", "setsar=3/2,stereo3d=ar:abr", "-fps_mode", "passthrough",
      "-pix_fmt", "rgb24", "-f", "framecrc", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.equal(result.exitCode, 0, stderr);
  const lines = (volume.readFileSync("/out", "utf8") as string).trim().split("\n");
  assert.ok(lines.includes("#dimensions 0: 3x2"));
  assert.ok(lines.includes("#sar 0: 3/2"));
  assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line => line.split(",").map(Number)),
    [[0, 0, 0, 1, 18, 63504537]]);
});

it("cancels during pair packing before replacing output", async t => {
  const volume = Volume.fromJSON({ "/in": Buffer.from(reference[0]!.input, "hex"), "/out": "keep" });
  const controller = new AbortController();
  const reason = new Error("cancel stereo pair packing");
  const allocateMemory = MediaBudgetTracker.prototype.allocateMemory;
  let packing = false;
  t.mock.method(MediaBudgetTracker.prototype, "allocateMemory", function (this: MediaBudgetTracker, bytes: number) {
    allocateMemory.call(this, bytes);
    if (bytes === 256) { packing = true; controller.abort(reason); }
  });
  await assert.rejects(executeWithVolume(createFfmpegCommand(), {
    command: "ffmpeg", cwd: "/", env: {}, signal: controller.signal,
    args: ["-y", "-v", "error", "-f", "rawvideo", "-pix_fmt", "rgb24", "-s", "4x4", "-r", "4",
      "-i", "/in", "-vf", "stereo3d=ar:sbsr", "-pix_fmt", "rgb24", "-f", "rawvideo", "/out"],
    stdin: (async function* () {})(), stdout: { async write() {} }, stderr: { async write() {} }
  }, volume), reason);
  assert.ok(packing);
  assert.equal(volume.readFileSync("/out", "utf8"), "keep");
});
