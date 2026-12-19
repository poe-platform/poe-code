import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { createSyntheticMp4, MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import reference from "./overlay-split-reference.json" with { type: "json" };

async function run(fixture = reference[0]!, options: FfmpegCommandsOptions = {},
  args = fixture.args, signal = new AbortController().signal, input = Buffer.from(fixture.inputHex, "hex")) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP",
    ...(fixture.secondHex ? { "/desired": Buffer.from(fixture.secondHex, "hex") } : {}) });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume).catch(error => {
    assert.equal(volume.readFileSync("/out", "utf8"), "KEEP");
    throw error;
  });
  assert.deepEqual(volume.readFileSync("/in"), input);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Recorded FFmpeg 5.1.4 WASM: three 12x8 YUV420 frames at 4 fps,
// with a 4x2 patch placed at (6, 2). Each split frame has its own luma ramp.
for (const fixture of reference) {
  it(`overlay routes ${fixture.name} inputs and preserves every frame`, async () => {
    const result = await run(fixture);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.output.length, 432);
    assert.equal(result.output.toString("hex"), fixture.outputHex);
  });
}

it("preserves the split input's timestamps and durations", async () => {
  const args = [...reference[0]!.args];
  args[args.lastIndexOf("rawvideo")] = "framecrc";
  const result = await run(reference[0]!, {}, args);
  assert.equal(result.exitCode, 0, result.stderr);
  const lines = result.output.toString().trim().split("\n");
  assert.ok(lines.includes("#tb 0: 1/4"));
  assert.deepEqual(lines.filter(line => !line.startsWith("#")).map(line =>
    line.split(",").slice(0, 5).map(Number)), [[0, 0, 0, 1, 144], [0, 1, 1, 1, 144], [0, 2, 2, 1, 144]]);
});

it("decodes a compressed split source once for both overlay pads", async () => {
  const input = Buffer.from(createSyntheticMp4({ width: 16, height: 16, fps: 4, frameCount: 3 }));
  const args = ["-v", "error", "-y", "-i", "/in", ...reference[0]!.args.slice(13)];
  let decodedFrames = 0;
  const result = await run(reference[0]!, { onMetrics(stats) { decodedFrames = stats.decodedFrames; } }, args,
    new AbortController().signal, input);
  assert.equal(result.exitCode, 0, result.stderr);
  // Three decoded source pictures and three output composites; the crop retains native planes.
  assert.equal(decodedFrames, 6);
  assert.equal(result.output.length, 3 * 16 * 16 * 1.5);
});

for (const limits of [{ maxMemoryBytes: 1800 }, { maxOutputBytes: 431 }, { maxFrames: 5 }]) {
  it(`split overlay preserves output when exceeding ${Object.keys(limits)[0]}`, async () => {
    const result = await run(reference[0]!, { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes(Object.keys(limits)[0]!));
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("split overlay respects the CPU budget", async () => {
  await assert.rejects(run(reference[0]!, { limits: { maxCpuMs: -1 } }), /maxCpuMs/);
});

it("split overlay can be cancelled during composition without publishing output", async t => {
  const controller = new AbortController();
  const reason = new Error("cancel split overlay");
  const recordFrame = MediaBudgetTracker.prototype.recordFrame;
  t.mock.method(MediaBudgetTracker.prototype, "recordFrame", function (this: MediaBudgetTracker, width: number, height: number) {
    recordFrame.call(this, width, height);
    // Three decoded source frames, followed by the first overlay composite.
    if (this.getStats().decodedFrames === 4) queueMicrotask(() => controller.abort(reason));
  });
  await assert.rejects(run(reference[0]!, {}, reference[0]!.args, controller.signal), error => error === reason);
});
