import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./overlay-repeat-reference.json" with { type: "json" };

// RGB24 pixels recorded from FFmpeg 5.1.4 WASM: 2 main frames and 4 overlay
// frames at 4 fps. The last main picture remains underneath the moving overlay.
const main = Buffer.from(reference.inputA, "hex");
const overlay = Buffer.from(reference.inputB, "hex");
const expected = Buffer.from(reference.expectedHex, "hex");

async function run(option: string, format = "rgb24", options: FfmpegCommandsOptions = {}, extra: string[] = [],
  mainBytes = main, overlayBytes = overlay, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/main": mainBytes, "/overlay": overlayBytes, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg",
    args: ["-v", "error", "-y",
      "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "4x4", "-framerate", "4", "-i", "/main",
      "-f", "rawvideo", "-pixel_format", "rgb24", "-video_size", "2x2", "-framerate", "4", "-i", "/overlay",
      "-filter_complex", `[0:v][1:v]overlay=x=1:y=1:format=rgb${option ? `:${option}` : ""}[out]`,
      "-map", "[out]", "-fps_mode", "passthrough", "-pix_fmt", format, "-f", "rawvideo", ...extra, "/out"],
    cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume).catch(error => {
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    throw error;
  });
  assert.deepEqual(volume.readFileSync("/main"), mainBytes);
  assert.deepEqual(volume.readFileSync("/overlay"), overlayBytes);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

for (const format of ["rgb24", "rgba"]) {
  for (const option of ["", "shortest=0", "repeatlast=1", "eof_action=repeat",
    "shortest=1", "eof_action=pass", "eof_action=endall", "repeatlast=0"]) {
    it(`overlay ${option || "default"} preserves exact ${format} frames when the main ends first`, async () => {
      const count = ["", "shortest=0", "repeatlast=1", "eof_action=repeat"].includes(option) ? 4 : 2;
      const result = await run(option, format);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stderr, "");
      const rgb = expected.subarray(0, count * 48);
      const pixels = format === "rgb24" ? rgb : Buffer.from(Array.from({ length: rgb.length / 3 }, (_, i) =>
        [rgb[i * 3]!, rgb[i * 3 + 1]!, rgb[i * 3 + 2]!, 255]).flat());
      assert.equal(result.output.length, count * 16 * (format === "rgba" ? 4 : 3));
      assert.deepEqual(result.output, pixels);
    });
  }
}

it("overlay keeps equal-length output unchanged", async () => {
  const result = await run("", "rgb24", {}, [], main, overlay.subarray(0, 24));
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, expected.subarray(0, 96));
});

it("overlay repeats a shorter secondary without changing the main duration", async () => {
  const result = await run("", "rgb24", {}, [], main, overlay.subarray(0, 12));
  assert.equal(result.exitCode, 0, result.stderr);
  const pixels = Buffer.from(expected.subarray(0, 96));
  pixels.set(overlay.subarray(0, 6), 48 + 15);
  pixels.set(overlay.subarray(6, 12), 48 + 27);
  assert.deepEqual(result.output, pixels);
});

it("overlay gives repeated main frames their new timestamps", async () => {
  const result = await run("", "rgb24", {}, ["-fps_mode", "cfr", "-r", "4"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, expected);
});

it("overlay respects the explicit output frame count", async () => {
  const result = await run("", "rgb24", {}, ["-frames:v", "3"]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, expected.subarray(0, 144));
});

for (const limits of [{ maxFrames: 9 }, { maxOutputBytes: 191 }, { maxMemoryBytes: 400 }]) {
  it(`overlay preserves output when exceeding ${Object.keys(limits)[0]}`, async () => {
    const result = await run("", "rgb24", { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!));
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("overlay respects the CPU budget", async () => {
  await assert.rejects(run("", "rgb24", { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});

it("overlay preserves output on cancellation", async () => {
  const reason = new Error("overlay cancelled");
  await assert.rejects(run("", "rgb24", {}, [], main, overlay, AbortSignal.abort(reason)), error => error === reason);
});

it("overlay can be cancelled while extending the final main frame", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel repeated main frame");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    // Six decoded inputs, then the first three composited frames.
    if (this.getStats().decodedFrames === 9) queueMicrotask(() => controller.abort(reason));
  });
  await assert.rejects(run("", "rgb24", {}, [], main, overlay, controller.signal), error => error === reason);
});
