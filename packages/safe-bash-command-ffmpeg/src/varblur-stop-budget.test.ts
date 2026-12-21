import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { varblur } from "./varblur.js";

function frame(index: number, size = 8, format = 8) {
  const pixels = new Uint8Array(size * size * (format === 5 ? 3 : 1)).fill(37 + index);
  const data = new Uint8Array(size * size * 4);
  return { width: size, height: size, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
    native: { width: size, height: size, pixels, rgba: data, format, colorspace: 0, fullRange: 1 } };
}

for (const stop of ["shortest=1", "eof_action=endall", "eof_action=1", "shortest=1:eof_action=repeat"]) {
  it(`stops at either input with ${stop} and preserves timing`, async () => {
    for (const [mainCount, mapCount] of [[4, 2], [2, 4], [0, 2], [2, 0]] as const) {
      const main = Array.from({ length: mainCount }, (_, index) => frame(index));
      const maps = Array.from({ length: mapCount }, (_, index) => frame(index));
      for (const planes of [0, 1]) {
        const output = await varblur(main, maps, `planes=${planes}:${stop}`, new MediaBudgetTracker());
        assert.equal(output.length, Math.min(mainCount, mapCount));
        for (const [index, result] of output.entries()) {
          assert.deepEqual(result.native!.pixels, main[index]!.native.pixels);
          assert.equal(result.ptsSeconds, index / 4);
          assert.equal(result.durationSeconds, 0.25);
        }
      }
    }
  });
}

for (const format of [8, 5]) it(`bounds memory to emitted frames and reusable scratch (${format})`, async () => {
  const main = [0, 1, 2].map(index => frame(index, 8, format)), maps = main.slice(0, 2);
  const retained = 2 * 64 * (format === 5 ? 7 : 5);
  const scratch = format === 5 ? 64 * 14 + 128 : 64 * 4;
  for (const stop of ["shortest=1", "eof_action=endall"]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: retained + scratch });
    assert.equal((await varblur(main, maps, stop, budget)).length, 2);
    assert.equal(budget.getStats().peakMemoryBytes, retained + scratch);
    assert.equal(budget.getStats().currentMemoryBytes, retained);
    await assert.rejects(varblur(main, maps, stop, new MediaBudgetTracker({ maxMemoryBytes: retained + scratch - 1 })),
      { limitName: "maxMemoryBytes" });
  }
});

it("checks transform work and cancellation before emitting the second frame", async () => {
  for (const stop of ["shortest=1", "eof_action=endall"]) for (const abort of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop");
    let frames = 0;
    budget.recordFrame = () => {
      if (++frames === 2) {
        if (abort) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(varblur([frame(0), frame(1), frame(2)], [frame(0), frame(1)], stop, budget, controller.signal),
      error => error === reason);
    assert.equal(frames, 2);
  }
});

it("rejects invalid stop options", async () => {
  for (const argument of ["shortest=2", "shortest=0.5", "shortest=", "eof_action=3", "eof_action=", "eof_action=unknown"]) {
    await assert.rejects(varblur([frame(0)], [frame(0)], argument, new MediaBudgetTracker()), /varblur: invalid/);
  }
});
