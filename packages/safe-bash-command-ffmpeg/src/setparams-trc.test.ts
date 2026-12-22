import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { setparams } from "./setparams.js";
import { createFfmpegCommand, type FfmpegCommandsOptions } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import fixture from "./fixtures/setparams-trc.json" with { type: "json" };

const input = Buffer.from(fixture.inputHex, "hex");
async function run(args: string[], options?: FfmpegCommandsOptions, signal = new AbortController().signal) {
  const volume = Volume.fromJSON({ "/in": input });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(options), {
    command: "ffmpeg", args, cwd: "/", env: {}, signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  return { result, stderr, output: volume.existsSync("/out") ? volume.readFileSync("/out") : undefined };
}
function args(filter: string) {
  const result = [...fixture.cases[0]!.args];
  result[result.indexOf("-vf") + 1] = filter;
  return result;
}

// Compact FFmpeg 7.0.2 recordings; all files are in memory, with no native runtime calls.
for (const record of fixture.cases) {
  it(`matches recorded setparams ${record.name} pixels, timing and frame metadata`, async () => {
    const { result, stderr, output } = await run(record.args);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
    assert.deepEqual(stderr.trim().split("\n").slice(2), record.lines);
  });
}

it("preserves tags across graph links without mutating the sibling branch", async () => {
  const command = args("");
  command.splice(command.indexOf("-vf"), 2, "-filter_complex",
    "[0:v]split[a][b];[a]setparams=color_trc=linear[mid];[mid]setparams=color_trc=auto,showinfo=0[left];[b]showinfo=0[right];[left][right]hstack[out]",
    "-map", "[out]");
  const { result, stderr } = await run(command);
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(stderr.split("\n").filter(line => line.startsWith("[showinfo] color_")).map(line => line.split("color_trc:")[1]),
    ["linear", "linear", "linear", "unknown", "unknown", "unknown"]);
});

it("keeps replay lazy through metadata changes until trim", async () => {
  const { result, stderr, output } = await run(args("loop=loop=-1:size=1,setparams=color_trc=smpte2084,trim=end_frame=2,showinfo=0"));
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, Buffer.concat([input.subarray(0, 144), input.subarray(0, 144)]));
  assert.equal(stderr.split("color_trc:smpte2084").length - 1, 2);
});

for (const option of ["color_trc=invalid", "color_trc=19", "color_trc=-2", "color_trc=", "typo=bt709", "color_trc=linear:auto"]) {
  it(`rejects invalid setparams ${option}`, async () => {
    const { result, stderr, output } = await run(args(`setparams=${option}`));
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes("setparams"), stderr);
    assert.equal(output, undefined);
  });
}

it("charges descriptors without copying pixels and honors the descriptor memory limit", async () => {
  const metrics: Parameters<NonNullable<FfmpegCommandsOptions["onMetrics"]>>[0][] = [];
  for (const filter of ["null", "setparams=color_trc=linear", "setparams=color_trc=auto"]) {
    const { result, stderr, output } = await run(args(filter), { onMetrics: value => { metrics.push(value); } });
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(output, input);
  }
  assert.equal(metrics[1]!.decodedFrames, metrics[0]!.decodedFrames);
  assert.equal(metrics[1]!.peakMemoryBytes - metrics[0]!.peakMemoryBytes, 3 * 128);
  assert.equal(metrics[2]!.peakMemoryBytes, metrics[0]!.peakMemoryBytes);
  const { result, stderr } = await run(args("setparams=color_trc=linear"), { limits: { maxMemoryBytes: metrics[0]!.peakMemoryBytes } });
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxMemoryBytes"), stderr);
});

it("changes actual frame metadata, shares pixels and honors cancellation between frames", async () => {
  const controller = new AbortController();
  const frame = { width: 8, height: 6, data: new Uint8Array(192), ptsSeconds: 0.25, durationSeconds: 0.25,
    keyframe: true, colorMetadata: { primaries: 9, range: 1 }, colorPrimaries: "bt2020", interlaced: true, topFieldFirst: false };
  const budget = new MediaBudgetTracker();
  const frames = setparams([frame, frame], "color_trc=linear", budget, controller.signal);
  const first = (await frames.next()).value!;
  assert.equal(first.data, frame.data);
  assert.deepEqual(first, { ...frame, colorTransfer: "linear", colorMetadata: { primaries: 9, range: 1, transfer: 8 } });
  assert.deepEqual(frame.colorMetadata, { primaries: 9, range: 1 });
  controller.abort(new Error("stop setparams"));
  await assert.rejects(frames.next(), error => error === controller.signal.reason);
  assert.equal(budget.getStats().currentMemoryBytes, 128);
});

for (const limits of [{ maxPixelsPerFrame: 47 }, { maxFrames: 2 }, { maxOutputBytes: 200 }]) {
  it(`honors ${Object.keys(limits)[0]} before writing output`, async () => {
    const { result, stderr, output } = await run(args("setparams=color_trc=linear,showinfo"), { limits });
    assert.notEqual(result.exitCode, 0);
    assert.ok(stderr.includes(Object.keys(limits)[0]!), stderr);
    assert.equal(output, undefined);
  });
}

it("honors the final option value and preserves earlier filter tags with auto", async () => {
  const { result, stderr, output } = await run(args("setparams=color_trc=linear,setparams=color_trc=bt709:color_trc=auto,showinfo=0"));
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(output, input);
  assert.equal(stderr.split("color_trc:linear").length - 1, 3);
});
