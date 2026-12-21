import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { identity } from "./identity.js";

function frame(index: number) {
  const data = new Uint8Array(8);
  return { width: 2, height: 1, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
    filterMetadata: { retained: String(index) },
    native: { pixels: new Uint8Array(6), rgba: data, width: 2, height: 1, format: 5, colorspace: 0, fullRange: 0 } };
}

for (const option of ["eof_action=pass", "repeatlast=0"]) {
  it(`preserves trailing frames without stale scores or pixel copies: ${option}`, async () => {
    const main = Array.from({ length: 4 }, (_, index) => frame(index));
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 2300 });
    const output = await identity(main, main.slice(0, 2), option, budget);
    assert.equal(output.length, 4);
    for (let index = 0; index < main.length; index++) {
      assert.equal(output[index]!.data, main[index]!.data);
      assert.equal(output[index]!.native, main[index]!.native);
      assert.equal(output[index]!.ptsSeconds, index / 4);
      assert.equal(output[index]!.durationSeconds, 0.25);
      assert.deepEqual(main[index]!.filterMetadata, { retained: String(index) });
    }
    assert.equal(output[1]!.filterMetadata!["lavfi.identity.identity_avg"], "1.000000");
    assert.deepEqual(output.slice(2).map(frame => frame.filterMetadata), [{ retained: "2" }, { retained: "3" }]);
    assert.ok(budget.getStats().peakMemoryBytes <= 2300);
  });

  it(`passes an empty reference without measuring or copying frames: ${option}`, async () => {
    const main = [frame(0), frame(1)];
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 16 });
    const output = await identity(main, [], option, budget);
    assert.deepEqual(output, main);
    assert.equal(output[0], main[0]);
    assert.equal(budget.getStats().currentMemoryBytes, 16);
    const limited = new MediaBudgetTracker({ maxMemoryBytes: 8 });
    await assert.rejects(identity(main, [], option, limited), /maxMemoryBytes/);
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  });

  it(`checks cancellation and CPU during passthrough: ${option}`, async () => {
    for (const cancel of [false, true]) {
      const main = [frame(0), frame(1)];
      const budget = new MediaBudgetTracker();
      const controller = new AbortController(), reason = new Error("stop passthrough");
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === 2) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(identity(main, [], option, budget, controller.signal), error => error === reason);
      assert.equal(checks, 2);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  });
}
