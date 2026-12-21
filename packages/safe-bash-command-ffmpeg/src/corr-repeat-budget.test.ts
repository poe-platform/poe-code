import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { corr } from "./corr.js";

function frame(ptsSeconds: number, reverse = false) {
  const pixels = Uint8Array.from({ length: 8192 * 3 }, (_, i) => reverse ? 255 - i % 256 : i % 256);
  const data = new Uint8Array(8192 * 4);
  return { width: 128, height: 64, data, ptsSeconds, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width: 128, height: 64, format: 5, colorspace: 0, fullRange: 0 } };
}

for (const argument of ["", "eof_action=repeat", "shortest=0:eof_action=repeat"]) {
  it(`recomputes scores using the last reference without retaining pixel copies: ${argument}`, async () => {
    const main = [frame(0), frame(0.25, true), frame(0.5)];
    const reference = [frame(0)];
    const budget = new MediaBudgetTracker({ maxMemoryBytes: 3072 });
    const output = await corr(main, reference, argument, budget);
    assert.equal(output.length, 3);
    assert.deepEqual(output.map(value => value.filterMetadata!["lavfi.corr.corr.Y"]), ["1.000000", "-1.000000", "1.000000"]);
    for (const [index, value] of output.entries()) {
      assert.equal(value.data, main[index]!.data);
      assert.equal(value.native, main[index]!.native);
      assert.equal(value.ptsSeconds, main[index]!.ptsSeconds);
      assert.equal(value.durationSeconds, 0.25);
    }
    assert.equal(budget.getStats().peakMemoryBytes, 3072);
    const limited = new MediaBudgetTracker({ maxMemoryBytes: 2048 });
    await assert.rejects(corr(main, reference, argument, limited), /maxMemoryBytes/);
    assert.equal(limited.getStats().currentMemoryBytes, 0);
  });
}

it("checks CPU and cancellation during comparison with the repeated reference", async () => {
  const main = [frame(0), frame(0.25)], reference = [frame(0)];
  for (const cancel of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop repeated reference");
    let checks = 0;
    budget.checkCpu = () => {
      // Each frame has one initial check and two checks per pass per plane.
      if (++checks === 16) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(corr(main, reference, "eof_action=repeat", budget, controller.signal), error => error === reason);
    assert.equal(checks, 16);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("pairs differing timestamps and durations while preserving main timing", async () => {
  for (const other of [frame(0.25), { ...frame(0), durationSeconds: 0.5 }]) {
    const main = [frame(0), frame(0.25)];
    const output = await corr(main, [other], "eof_action=repeat", new MediaBudgetTracker());
    assert.deepEqual(output.map(value => value.ptsSeconds), [0, 0.25]);
    assert.deepEqual(output.map(value => value.durationSeconds), [0.25, 0.25]);
    assert.equal(output[1]!.filterMetadata!["lavfi.corr.corr.Y"], "1.000000");
    if (other.ptsSeconds > 0) assert.equal(output[0], main[0]);
  }
});
