import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { corr } from "./corr.js";

function frames(count: number) {
  return Array.from({ length: count }, (_, index) => {
    const data = new Uint8Array(8 * 8 * 4);
    return { width: 8, height: 8, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
      native: { pixels: new Uint8Array(8 * 8 * 3), rgba: data, width: 8, height: 8, format: 5, colorspace: 0, fullRange: 0 } };
  });
}

it("passes unmeasured main frames without copying pixels or retaining previous scores", async () => {
  const main = frames(4);
  for (const argument of ["eof_action=pass", "repeatlast=0", "eof_action=repeat:repeatlast=0", "repeatlast=1:eof_action=pass", "repeatlast=no"]) {
    for (const count of [0, 2, 6]) {
      const measured = Math.min(count, main.length);
      const memory = measured * 1024 + (main.length - measured) * 8;
      const budget = new MediaBudgetTracker({ maxMemoryBytes: memory });
      const output = await corr(main, frames(count), argument, budget);
      assert.equal(output.length, 4);
      assert.equal(budget.getStats().currentMemoryBytes, memory);
      for (let index = 0; index < output.length; index++) {
        const frame = output[index]!;
        assert.equal(frame.data, main[index]!.data);
        assert.equal(frame.native, main[index]!.native);
        assert.equal(frame.ptsSeconds, index / 4);
        if (index < measured) assert.equal(frame.filterMetadata?.["lavfi.corr.corr_avg"], "0.000000");
        else assert.equal(frame, main[index]);
      }
      assert.ok(main.every(frame => !("filterMetadata" in frame)));
    }
  }
});

it("keeps unrelated metadata on frames after reference EOF", async () => {
  const main = frames(1).map(frame => ({ ...frame, filterMetadata: { retained: "yes" } }));
  const output = await corr(main, [], "eof_action=pass", new MediaBudgetTracker());
  assert.equal(output[0], main[0]);
  assert.deepEqual(output[0]!.filterMetadata, { retained: "yes" });
});

it("lets shortest and endall stop passthrough at reference EOF", async () => {
  for (const argument of ["eof_action=pass:shortest=1", "shortest=1:repeatlast=0", "repeatlast=0:eof_action=endall"]) {
    const output = await corr(frames(4), frames(2), argument, new MediaBudgetTracker());
    assert.equal(output.length, 2);
  }
});

it("releases array entries when passthrough exceeds its memory budget", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 8 });
  await assert.rejects(corr(frames(2), [], "repeatlast=0", budget), /maxMemoryBytes/);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU and cancellation during measurements and after reference EOF", async () => {
  for (const stop of [2, 4, 15, 16]) {
    for (const cancel of [false, true]) {
      const controller = new AbortController(), reason = new Error("stop corr passthrough");
      const budget = new MediaBudgetTracker();
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === stop) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(corr(frames(4), frames(2), "eof_action=pass", budget, controller.signal), error => error === reason);
      assert.equal(checks, stop);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  }
});

it("validates repeatlast and honors the final eof_action value", async () => {
  await assert.rejects(corr(frames(1), frames(1), "repeatlast=2", new MediaBudgetTracker()), /invalid repeatlast/);
  await assert.rejects(corr(frames(1), [], "eof_action=pass:eof_action=repeat", new MediaBudgetTracker()), /frame counts/);
});
