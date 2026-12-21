import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { huesaturation } from "./huesaturation.js";

function frame(width = 8, height = 8) {
  const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => [200, 30, 40, 17][i % 4]!);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels: data, rgba: data, width, height, format: 26, colorspace: 0, fullRange: 1 } };
}
const options = "strength=2:colors=r:intensity=-1";

it("reserves each output before allocation and releases failed reservations", async () => {
  const input = frame();
  for (const maxMemoryBytes of [input.data.length - 1, input.data.length * 2 - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(7);
    await assert.rejects(huesaturation([input, input], options, budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 7);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: input.data.length * 2 });
  const outputs = await huesaturation([input, input], options, budget);
  assert.equal(budget.getStats().currentMemoryBytes, input.data.length * 2);
  assert.notEqual(outputs[0]!.data, outputs[1]!.data);
  for (const output of outputs) {
    assert.equal(output.ptsSeconds, input.ptsSeconds);
    assert.equal(output.durationSeconds, input.durationSeconds);
    assert.equal(output.native, undefined);
    for (let i = 0; i < output.data.length; i += 4) assert.deepEqual([...output.data.subarray(i, i + 4)], [0, 0, 0, 17]);
  }
  assert.deepEqual(input, frame());
});

it("bounds cumulative RGB sample work across frames", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxSamplesPerTrack: 8 * 8 * 3 });
  await assert.rejects(huesaturation([input, input], options, budget), { limitName: "maxSamplesPerTrack" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU and yields for cancellation inside a frame", async () => {
  for (const abort of [false, true]) {
    const input = frame(256, 256), before = input.data.slice();
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop huesaturation");
    let checks = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => {
      if (++checks === 3) {
        if (abort) timer = setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    try {
      await assert.rejects(huesaturation([input], options, budget, controller.signal), error => error === reason);
    } finally { clearImmediate(timer); }
    assert.deepEqual(input.data, before);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects an aborted signal before allocating", async () => {
  const controller = new AbortController();
  controller.abort(new Error("already stopped"));
  const budget = new MediaBudgetTracker();
  await assert.rejects(huesaturation([frame()], options, budget, controller.signal), /already stopped/);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("preserves defaults, zero strength and empty color selection", async () => {
  const input = frame();
  for (const argument of ["", "intensity=0", "intensity=-1:strength=0", "intensity=-1:colors=0"]) {
    const budget = new MediaBudgetTracker();
    assert.deepEqual((await huesaturation([input], argument, budget))[0]!.data, input.data);
  }
});

it("combines color flags as a union and accepts positional options", async () => {
  for (const colors of ["r", "r+r", "a-g-b-c-m-y", "1"]) {
    const input = frame();
    const [output] = await huesaturation([input], `0:0:-1:${colors}:2`, new MediaBudgetTracker());
    assert.deepEqual([...output!.data.subarray(0, 4)], [0, 0, 0, 17]);
  }
});

for (const argument of ["strength=-1", "strength=101", "strength=NaN", "strength=", "colors=64", "colors=unknown", "colors=1.5", "intensity=2", "hue=181", "saturation=2", "unknown=1"]) {
  it(`rejects unsupported options: ${argument}`, async () => {
    await assert.rejects(huesaturation([frame()], argument, new MediaBudgetTracker()), /huesaturation/);
  });
}
