import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { varblur } from "./varblur.js";

function frame(index: number, value: number) {
  const width = 128, height = 128;
  const pixels = new Uint8Array(width * height * 3).fill(value);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 1 } };
}

for (const argument of ["", "eof_action=repeat", "eof_action=0"]) {
  it(`reuses the final map and preserves main timing (${argument || "default"})`, async () => {
    const main = Array.from({ length: 4 }, (_, i) => frame(i, 37 + i));
    const maps = [frame(0, 0), frame(1, 255)];
    const retained = 4 * 128 * 128 * 7;
    const peak = retained + 128 * 128 * 4;
    const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
    const output = await varblur(main, maps, argument, budget);
    assert.equal(output.length, 4);
    assert.equal(budget.getStats().currentMemoryBytes, retained);
    assert.equal(budget.getStats().peakMemoryBytes, peak);
    for (const [index, result] of output.entries()) {
      assert.deepEqual(result.native!.pixels, main[index]!.native.pixels);
      assert.notEqual(result.native!.pixels, main[index]!.native.pixels);
      assert.equal(result.ptsSeconds, index / 4);
      assert.equal(result.durationSeconds, 0.25);
    }
    assert.deepEqual(maps[1]!.native.pixels, new Uint8Array(128 * 128 * 3).fill(255));
    await assert.rejects(varblur(main, maps, argument, new MediaBudgetTracker({ maxMemoryBytes: peak - 1 })),
      { limitName: "maxMemoryBytes" });
  });
}

it("checks CPU and cancellation while processing frames after radius-map EOF", async () => {
  for (const cancel of [false, true]) {
    const main = Array.from({ length: 4 }, (_, i) => frame(i, 37));
    const maps = [frame(0, 0), frame(1, 255)];
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop repeated-map rendering");
    let checks = 0;
    const recordFrame = budget.recordFrame.bind(budget);
    let frameCount = 0;
    budget.recordFrame = (width, height) => { frameCount++; recordFrame(width, height); };
    budget.checkCpu = () => {
      if (frameCount !== 3 || ++checks !== 2) return;
      if (cancel) controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(varblur(main, maps, "eof_action=repeat", budget, controller.signal), error => error === reason);
    assert.equal(frameCount, 3);
    assert.equal(budget.getStats().currentMemoryBytes, 3 * 128 * 128 * 7);
  }
});

it("rejects missing radius maps and unsupported EOF actions", async () => {
  const main = [frame(0, 37)];
  await assert.rejects(varblur(main, [], "", new MediaBudgetTracker()), /radius map/);
  for (const argument of ["eof_action=", "eof_action=garbage", "eof_action=3"]) {
    await assert.rejects(varblur(main, main, argument, new MediaBudgetTracker()), /eof_action/);
  }
});
