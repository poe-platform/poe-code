import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker, type MediaVideoFrame } from "@poe-code/mp4-ast";
import { amplify } from "./amplify.js";

function frames(count = 8, width = 2, height = 2): MediaVideoFrame[] {
  return Array.from({ length: count }, (_, n) => {
    const data = new Uint8Array(width * height * 4).fill(80);
    const pixels = new Uint8Array(width * height).fill(80);
    return { width, height, data, ptsSeconds: n / 4, durationSeconds: 0.25, keyframe: true,
      native: { pixels, rgba: data, width, height, format: 8, colorspace: 5, fullRange: 1 } };
  });
}

it("charges retained output without copying the input clip or allocating a second window", async () => {
  const input = frames();
  const before = structuredClone(input);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 5 * (20 + 192) });
  const output = await amplify(input, "radius=1", "gray", budget);
  assert.equal(output.length, 5);
  assert.equal(budget.getStats().peakMemoryBytes, 5 * (20 + 192));
  assert.equal(budget.getStats().currentMemoryBytes, 5 * (20 + 192));
  assert.deepEqual(input, before);
  for (const [n, frame] of output.entries()) {
    assert.equal(frame.ptsSeconds, input[n + 1]!.ptsSeconds);
    assert.notEqual(frame.data, input[n + 2]!.data);
    assert.deepEqual(frame.native!.pixels, input[n + 2]!.native!.pixels);
  }
});

it("checks memory before allocation and releases partial output on failure", async () => {
  for (const limit of [211, 1059]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: limit });
    await assert.rejects(amplify(frames(), "radius=1", "gray", budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("does not copy pixels when the gray plane is disabled", async () => {
  const input = frames();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 5 * 192 });
  const output = await amplify(input, "radius=1:planes=0", "gray", budget);
  for (const [n, frame] of output.entries()) {
    assert.equal(frame.data, input[n + 2]!.data);
    assert.equal(frame.native, input[n + 2]!.native);
    assert.equal(frame.ptsSeconds, input[n + 1]!.ptsSeconds);
  }
});

it("cancels during pixel work and releases retained output", async () => {
  const controller = new AbortController();
  const reason = new Error("stop amplify");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 129) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(amplify(frames(130, 64, 64), "radius=63", "gray", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU while reading the temporal samples and preserves failure reasons", async () => {
  const budget = new MediaBudgetTracker();
  const reason = new Error("CPU budget exhausted");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 5) throw reason; };
  await assert.rejects(amplify(frames(4, 64, 64), "radius=1", "gray", budget), error => error === reason);
  assert.equal(checks, 5);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("honors cancellation during warm-up without allocating output", async () => {
  const controller = new AbortController();
  const reason = new Error("stop warm-up");
  controller.abort(reason);
  const budget = new MediaBudgetTracker();
  await assert.rejects(amplify(frames(1), "", "gray", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("reads current pixels after upstream invalidation and rejects incompatible frames", async () => {
  const input = frames(4).map(frame => ({ ...frame, native: { ...frame.native!, rgba: new Uint8Array(0) } }));
  const output = await amplify(input, "radius=1", "gray", new MediaBudgetTracker());
  assert.deepEqual(output[0]!.native!.pixels, new Uint8Array(4).fill(80));
  await assert.rejects(amplify(input, "radius=1", "rgb24", new MediaBudgetTracker()), /amplify: only 8-bit grayscale/);
  await assert.rejects(amplify([...frames(1), ...frames(1, 4)], "radius=1", "gray", new MediaBudgetTracker()), /matching dimensions/);
});

for (const format of [0, 4, 5, 12, 13, 14]) {
  it(`accounts for retained YUV format ${format} output and preserves center planes`, async () => {
    const samples = format === 0 || format === 12 ? 6 : format === 4 || format === 13 ? 8 : 12;
    const input = frames(5).map((frame, index) => ({ ...frame,
      native: { ...frame.native!, format, pixels: new Uint8Array(samples).fill(index * 30) }
    }));
    const before = structuredClone(input);
    const bytes = samples + 16 + 192;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 2 * bytes });
    const output = await amplify(input, "radius=1:planes=1", "yuv444p", budget);
    assert.equal(budget.getStats().currentMemoryBytes, 2 * bytes);
    for (const [index, frame] of output.entries()) {
      assert.equal(frame.native!.format, format);
      assert.deepEqual(frame.native!.pixels.subarray(4), input[index + 2]!.native!.pixels.subarray(4));
    }
    assert.deepEqual(input, before);
    const limited = new MediaBudgetTracker({ maxMemoryBytes: 2 * bytes - 1 });
    await assert.rejects(amplify(input, "radius=1", "yuv444p", limited), { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  });
}

it("meters unselected YUV plane copies and cancels before retaining output", async () => {
  const input = frames(4, 64, 64).map(frame => ({ ...frame,
    native: { ...frame.native!, format: 5, pixels: new Uint8Array(64 * 64 * 3).fill(80) }
  }));
  const budget = new MediaBudgetTracker();
  const controller = new AbortController();
  const reason = new Error("stop chroma copy");
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 9) setImmediate(() => controller.abort(reason)); };
  await assert.rejects(amplify(input, "radius=1:planes=1", "yuv444p", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("rejects changes in native pixel format", async () => {
  const input = frames(4);
  input[1] = { ...input[1]!, native: { ...input[1]!.native!, format: 5 } };
  await assert.rejects(amplify(input, "radius=1", "gray", new MediaBudgetTracker()), /matching pixel formats/);
});
