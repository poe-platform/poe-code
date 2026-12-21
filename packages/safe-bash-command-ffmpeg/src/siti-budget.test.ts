import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { siti } from "./siti.js";

function frame(width = 128, height = 128) {
  const pixels = new Uint8Array(width * height).fill(200, width * height / 2);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 8, colorspace: 0, fullRange: 1 } };
}

async function collect(frames: ReturnType<typeof siti>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}

const quiet = { logLevel: 0, async write() {} };

it("retains original pixels and clocks with only one previous plane and one scratch plane", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 5 * 128 * 128 + 512 });
  const output = await collect(siti([input, input], "", "gray", budget, quiet));
  for (const value of output) {
    assert.equal(value.data, input.data);
    assert.equal(value.native, input.native);
    assert.equal(value.ptsSeconds, input.ptsSeconds);
    assert.equal(value.durationSeconds, input.durationSeconds);
    assert.equal(value.filterMetadata!["lavfi.siti.ti"], "0.00");
  }
  assert.equal(budget.getStats().peakMemoryBytes, 5 * 128 * 128 + 512);
  assert.equal(budget.getStats().currentMemoryBytes, 512);
});

it("charges scratch and retained metadata before allocation", async () => {
  for (const limit of [5 * 128 * 128 - 1, 5 * 128 * 128 + 300]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: limit });
    await assert.rejects(collect(siti([frame(), frame()], "", "gray", budget, quiet)), { limitName: "maxMemoryBytes" });
  }
});

it("checks work during Sobel, deviation, and motion passes and preserves failures", async () => {
  for (const stop of [3, 7, 11, 15, 19, 23]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("stop pixel work");
    let checks = 0;
    let writes = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(collect(siti([frame()], "1", "gray", budget,
      { logLevel: 32, async write() { writes++; } })), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.equal(writes, 0);
  }
});

it("cooperatively cancels during pixels and releases its buffers", async () => {
  const controller = new AbortController();
  const reason = new Error("stop siti");
  const budget = new MediaBudgetTracker();
  budget.checkCpu = () => { setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(siti([frame(512, 512)], "1", "gray", budget, quiet, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases scratch when stopped early and propagates diagnostic write failures", async () => {
  for (const reject of [false, true]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("diagnostic sink failed");
    const frames = siti([frame(), frame()], "1", "gray", budget,
      { logLevel: 32, async write() { if (reject) throw reason; } });
    await frames.next();
    if (reject) await assert.rejects(frames.return(undefined), error => error === reason);
    else await frames.return(undefined);
    assert.equal(budget.getStats().currentMemoryBytes, 256);
  }
});

it("rejects dimension changes and unsupported formats without reporting partial success", async () => {
  const { native: ignoredNative, ...rgba } = frame();
  for (const input of [[frame(), frame(4, 4)], [rgba]]) {
    const budget = new MediaBudgetTracker();
    let writes = 0;
    await assert.rejects(collect(siti(input, "1", "rgb24", budget,
      { logLevel: 32, async write() { writes++; } })), /siti:/);
    assert.equal(writes, 0);
  }
});
