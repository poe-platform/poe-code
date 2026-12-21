import assert from "node:assert/strict";
import { it } from "node:test";
import { Volume } from "memfs";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { vignette } from "./vignette.js";
import { createFfmpegCommand } from "./index.js";
import { executeWithVolume } from "./test-filesystem.test.js";
import cases from "./fixtures/vignette.json" with { type: "json" };

async function run(input: Buffer, width: number, height: number, filter: string) {
  const volume = Volume.fromJSON({ "/in": input, "/out": "KEEP" });
  let stderr = "";
  const result = await executeWithVolume(createFfmpegCommand(), {
    args: ["-v", "error", "-y", "-f", "rawvideo", "-pixel_format", "gray", "-video_size", `${width}x${height}`,
      "-framerate", "4", "-i", "/in", "-vf", filter, "-fps_mode", "passthrough", "-pix_fmt", "gray",
      "-bitexact", "-f", "rawvideo", "/out"],
    cwd: "/", env: {}, signal: new AbortController().signal,
    stdin: (async function* () {})(), stdout: { async write() {} },
    stderr: { async write(data: Uint8Array) { stderr += new TextDecoder().decode(data); } }
  } as never, volume);
  return { ...result, stderr, output: volume.readFileSync("/out") as Buffer };
}

// Three-frame, byte-exact FFmpeg 7.0.2 recordings, with and without dithering.
for (const { width, height, input, outputs } of cases) {
  for (const [dither, expected] of outputs.entries()) {
    it(`matches backward vignette at ${width}x${height} with dither=${dither}`, async () => {
      const result = await run(Buffer.from(input, "base64"), width, height,
        `vignette=a=PI/5:x0=${width / 2}:y0=${height / 2}:mode=backward:eval=frame:dither=${dither}:aspect=1/1`);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.output.length, width * height * 3);
      assert.deepEqual(result.output, Buffer.from(expected, "base64"));
    });
  }
}

it("preserves all source frames through the null control", async () => {
  const { width, height, input } = cases[0]!;
  const source = Buffer.from(input, "base64");
  const result = await run(source, width, height, "null");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, source);
});

function frame(width = 8, height = 6) {
  return { width, height, data: new Uint8Array(width * height * 4).fill(64),
    ptsSeconds: 0, durationSeconds: 0.25, keyframe: true };
}

it("reevaluates angle expressions per frame and retains timestamps and input bytes", async () => {
  const first = frame();
  const second = { ...first, ptsSeconds: 0.25 };
  const result = await vignette([first, second], "a=n*PI/5:mode=backward:eval=frame:dither=0", "gray",
    new MediaBudgetTracker(), 1, 4);
  assert.deepEqual(result[0]!.data, first.data);
  assert.ok(result[1]!.data[0]! > first.data[0]!);
  assert.equal(result[1]!.data[(3 * 8 + 4) * 4], 64);
  assert.deepEqual(result.map(({ ptsSeconds, durationSeconds }) => [ptsSeconds, durationSeconds]), [[0, 0.25], [0.25, 0.25]]);
  assert.deepEqual(first.data, new Uint8Array(8 * 6 * 4).fill(64));
});

it("keeps init factors and honors positional options and dither aliases", async () => {
  const { width, height, input, outputs } = cases[0]!;
  const result = await run(Buffer.from(input, "base64"), width, height, "vignette=PI/5:24:24:backward:init:off:1/1");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.output, Buffer.from(outputs[0]!, "base64"));
});

it("admits scratch before allocation and releases it on rejection", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 8 * 6 * 4 - 1 });
  await assert.rejects(vignette([frame()], "mode=backward", "gray", budget, 1, 4), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
  assert.equal(budget.getStats().peakMemoryBytes, 8 * 6 * 4);
});

it("reuses one factor map and releases scratch while retaining output storage", async () => {
  const budget = new MediaBudgetTracker();
  await vignette([frame(), frame(), frame()], "mode=backward:eval=frame", "gray", budget, 1, 4);
  assert.equal(budget.getStats().currentMemoryBytes, 8 * 6 * 5 * 3);
  assert.equal(budget.getStats().peakMemoryBytes, 8 * 6 * (5 * 3 + 4));
});

it("checks cancellation between frames and within factor generation", async () => {
  for (const size of [8, 128]) {
    const controller = new AbortController();
    const budget = new MediaBudgetTracker();
    const reason = new Error("stop vignette");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 1) controller.abort(reason); };
    await assert.rejects(vignette([frame(size, size), frame(size, size)], "mode=backward", "gray",
      budget, 1, 4, controller.signal), error => error === reason);
    assert.equal(checks, 1);
    assert.ok(budget.getStats().currentMemoryBytes <= size * size * 5);
  }
});

it("checks CPU within a frame and releases its factor map on failure", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("CPU exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) throw reason; };
  await assert.rejects(vignette([frame(128, 128)], "mode=backward", "gray", budget, 1, 4), error => error === reason);
  assert.equal(checks, 2);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const option of ["unknown=1", "mode=reverse", "eval=each", "dither=2", "aspect=0", "angle="]) {
  it(`rejects ${option} without replacing the output`, async () => {
    const result = await run(Buffer.alloc(48, 64), 8, 6, `vignette=${option}`);
    assert.notEqual(result.exitCode, 0);
    assert.ok(result.stderr.includes("vignette:"), result.stderr);
    assert.equal(result.output.toString(), "KEEP");
  });
}

it("rejects unsupported color input", async () => {
  await assert.rejects(vignette([frame()], "mode=backward", "rgb24", new MediaBudgetTracker(), 1, 4), /only 8-bit grayscale/);
});
