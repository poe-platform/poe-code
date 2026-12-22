import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker, scaleVideoPicture } from "@poe-code/mp4-ast";
import { createMaskfun } from "./maskfun.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";

// Complete four-frame YUV444P outputs recorded with FFmpeg 7.0.2.
const cases = JSON.parse(gunzipSync(readFileSync(new URL("./fixtures/maskfun-fill.json.gz", import.meta.url))).toString()) as {
  name: string; args: string[]; input: string; output: string;
}[];
for (const fixture of cases) {
  it(`fills every plane after a selected-plane sum reaches the limit: ${fixture.name}`, async () => {
    const volume = Volume.fromJSON({ "/0": Buffer.from(fixture.input, "hex") });
    let stderr = "";
    const result = await executeWithVolume(createFfmpegCommand(), {
      command: "ffmpeg", args: fixture.args, cwd: "/", env: {}, signal: new AbortController().signal,
      stdin: (async function* () {})(), stdout: { async write() {} },
      stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
    }, volume);
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(volume.readFileSync("/out"), Buffer.from(fixture.output, "hex"));
  });
}

function frame(width = 8, height = 1) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height * 3);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, rgba: data, pixels, format: 5, colorspace: 5, fullRange: 0 } };
}

it("thresholds only selected planes below the sum limit and preserves frame metadata", async () => {
  const input = frame();
  input.native.pixels.set([0, 59, 60, 61, 179, 180, 181, 255]);
  input.native.pixels.fill(250, 8, 16);
  input.native.pixels.fill(20, 16);
  const before = structuredClone(input);
  const output = await createMaskfun("low=60:high=180:sum=200:fill=73:planes=1", "yuv444p", new MediaBudgetTracker())(input);
  assert.deepEqual([...output.native!.pixels], [0, 0, 0, 61, 179, 180, 255, 255,
    ...Array(8).fill(250), ...Array(8).fill(20)]);
  assert.deepEqual(input, before);
  assert.equal(output.ptsSeconds, input.ptsSeconds);
  assert.equal(output.durationSeconds, input.durationSeconds);
  assert.equal(output.keyframe, input.keyframe);
  assert.equal(output.native!.rgba, output.data);
  assert.deepEqual(output.data, scaleVideoPicture(output, input.width, input.height));
  for (const planes of [0, 8]) {
    assert.equal(await createMaskfun(`planes=${planes}`, "yuv444p", new MediaBudgetTracker({ maxMemoryBytes: 0 }))(input), input);
  }
});

it("reserves retained output and bounded conversion scratch, and charges every plane", async () => {
  const input = frame(128, 128);
  input.native.pixels.fill(100);
  const retained = input.data.byteLength + input.native.pixels.byteLength;
  const scratch = 4096 * 14 + 128;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: retained + scratch });
  await createMaskfun("sum=1:fill=73:planes=2", "yuv444p", budget)(input);
  assert.equal(budget.getStats().currentMemoryBytes, retained);
  assert.equal(budget.getStats().peakMemoryBytes, retained + scratch);
  assert.equal(budget.getStats().decodedFrames, 3);
  for (const limits of [{ maxMemoryBytes: retained + scratch - 1 }, { maxFrames: 2 }, { maxPixelsPerFrame: 16383 }]) {
    const limited = new MediaBudgetTracker(limits);
    await assert.rejects(createMaskfun("sum=1:fill=73:planes=2", "yuv444p", limited)(input),
      { limitName: Object.keys(limits)[0] });
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  }
});

it("releases reservations on CPU exhaustion or cancellation in sum, fill, threshold, and conversion work", async () => {
  const input = frame(128, 128);
  input.native.pixels.fill(100);
  for (const sum of [1, 255, 65535]) for (const stop of [6, 10, 18]) for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop maskfun planes");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === stop) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(createMaskfun(`sum=${sum}:fill=73:planes=7`, "yuv444p", budget, controller.signal)(input),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("combines selected-plane sums and fills at equality", async () => {
  const input = frame(1);
  input.native.pixels.set([10, 250, 30]);
  for (const [sum, expected] of [[21, [0, 250, 255]], [20, [73, 73, 73]]] as const) {
    const output = await createMaskfun(`low=10:high=25:planes=5:fill=73:sum=${sum}`, "yuv444p", new MediaBudgetTracker())(input);
    assert.deepEqual([...output.native!.pixels], expected);
  }
});

it("rejects missing or malformed YUV planes before allocating", async () => {
  const input = frame();
  for (const native of [undefined, { ...input.native, rgba: new Uint8Array(1) },
    { ...input.native, pixels: new Uint8Array(1) }, { ...input.native, format: 8 }]) {
    const budget = new MediaBudgetTracker();
    const { native: ignoredNative, ...withoutNative } = input;
    await assert.rejects(createMaskfun("", "yuv444p", budget)(native ? { ...input, native } : withoutNative), /retained yuv444p/);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

it("preserves an existing output when the filled frames exceed the output limit", async () => {
  const fixture = cases[0]!;
  const volume = Volume.fromJSON({ "/0": Buffer.from(fixture.input, "hex"), "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand({ limits: { maxOutputBytes: fixture.output.length / 2 - 1 } }), {
    command: "ffmpeg", args: ["-y", ...fixture.args], cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); } }
  }, volume);
  assert.notEqual(result.exitCode, 0);
  assert.ok(stderr.includes("maxOutputBytes"), stderr);
  assert.equal(volume.readFileSync("/out").toString(), "KEEP");
});
