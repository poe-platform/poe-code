import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { varblur } from "./varblur.js";

function frame(index: number, format = 5) {
  const width = 128, height = 128;
  const pixels = new Uint8Array(width * height * (format === 5 ? 3 : 1)).fill(37 + index);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format, colorspace: 0, fullRange: 1 } };
}

for (const option of ["eof_action=pass", "eof_action=2", "repeatlast=0", "eof_action=repeat:repeatlast=0"]) {
  it(`reuses unchanged main frames after EOF without allocating (${option})`, async () => {
    for (const format of [5, 8]) {
      const main = Array.from({ length: 4 }, (_, i) => frame(i, format)), maps = main.slice(0, 2);
      const retained = 2 * (main[0]!.data.length + main[0]!.native.pixels.length);
      const peak = retained + 128 * 128 * 4;
      const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
      const output = await varblur(main, maps, option, budget);
      assert.equal(output.length, main.length);
      assert.equal(budget.getStats().currentMemoryBytes, retained);
      assert.equal(budget.getStats().peakMemoryBytes, peak);
      for (const [index, result] of output.entries()) {
        if (index < maps.length) assert.notEqual(result, main[index]);
        else assert.equal(result, main[index]);
        assert.equal(result.ptsSeconds, index / 4);
        assert.equal(result.durationSeconds, 0.25);
      }
      await assert.rejects(varblur(main, maps, option, new MediaBudgetTracker({ maxMemoryBytes: peak - 1 })),
        { limitName: "maxMemoryBytes" });
      assert.deepEqual(await varblur(main, [], option, new MediaBudgetTracker({ maxMemoryBytes: 1 })), main);
      for (const stop of ["shortest=1", "eof_action=endall"]) {
        assert.equal((await varblur(main, maps, `${option}:${stop}`, new MediaBudgetTracker())).length, 2);
      }
    }
  });
}

it("checks CPU and cancellation while passing through frames after EOF", async () => {
  for (const option of ["eof_action=pass", "repeatlast=0"]) for (const abort of [false, true]) {
    const main = [frame(0), frame(1)], budget = new MediaBudgetTracker();
    const controller = new AbortController(), reason = new Error("stop pass-through");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks !== 1) return;
      if (abort) controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(varblur(main, [], option, budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});

it("rejects invalid repeatlast options", async () => {
  for (const value of ["", "-1", "2", "0.5", "unknown"]) {
    await assert.rejects(varblur([frame(0)], [frame(0)], `repeatlast=${value}`, new MediaBudgetTracker()), /varblur: invalid repeatlast/);
  }
});
