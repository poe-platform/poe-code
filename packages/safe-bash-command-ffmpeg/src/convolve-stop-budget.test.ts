import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { convolve } from "./convolve.js";

function frame(index: number, impulse = false) {
  const width = 8, height = 8, data = new Uint8Array(256), pixels = new Uint8Array(192);
  if (impulse) {
    for (let plane = 0; plane < 3; plane++) pixels[plane * 64 + 36 + index] = 128;
  } else pixels.fill(12 * (index + 1));
  return { width, height, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
    native: { width, height, rgba: data, pixels, format: 5, colorspace: 5, fullRange: 0 } };
}

for (const stop of ["shortest=1", "eof_action=endall", "eof_action=1", "shortest=1:eof_action=repeat"]) {
  it(`stops at either input with ${stop}, including first-impulse and disabled-plane modes`, async () => {
    for (const [mainLength, impulseLength] of [[4, 2], [2, 4]] as const) {
      const main = Array.from({ length: mainLength }, (_, index) => frame(index));
      const impulses = Array.from({ length: impulseLength }, (_, index) => frame(index, true));
      for (const mode of ["impulse=all", "impulse=first", "planes=0"]) {
        const output = await convolve([main, impulses], `${mode}:noise=0:${stop}`, new MediaBudgetTracker());
        assert.equal(output.length, 2);
        for (const [index, result] of output.entries()) {
          assert.deepEqual(result.native!.pixels, main[index]!.native.pixels);
          assert.equal(result.ptsSeconds, index / 4);
          assert.equal(result.durationSeconds, 0.25);
        }
      }
    }
  });
}

it("reserves only emitted frames and scratch, retaining caller memory on failure", async () => {
  const main = [frame(0), frame(1), frame(2)], impulses = [frame(0, true), frame(1, true)];
  const bytes = 64 * 7, scratch = 64 * 14 + 128, caller = 17;
  for (const stop of ["shortest=1", "eof_action=endall"]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: caller + 2 * bytes + scratch });
    budget.allocateMemory(caller);
    assert.equal((await convolve([main, impulses], stop, budget)).length, 2);
    assert.equal(budget.getStats().peakMemoryBytes, caller + 2 * bytes + scratch);
    assert.equal(budget.getStats().currentMemoryBytes, caller + 2 * bytes);
    const limited = new MediaBudgetTracker({ maxMemoryBytes: caller + 2 * bytes + scratch - 1 });
    limited.allocateMemory(caller);
    await assert.rejects(convolve([main, impulses], stop, limited), { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, caller);
  }
});

it("checks work and cancellation before each frame and frees retained outputs", async () => {
  for (const abort of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop");
    let frames = 0;
    budget.recordFrame = () => {
      if (++frames === 2) {
        if (abort) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(convolve([[frame(0), frame(1), frame(2)], [frame(0, true), frame(1, true)]],
      "shortest=1", budget, controller.signal), error => error === reason);
    assert.equal(frames, 2);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects unsupported stop options and preserves the default matching-count requirement", async () => {
  for (const argument of ["shortest=2", "shortest=0.5", "shortest=", "eof_action=pass", "eof_action=2", "eof_action="]) {
    await assert.rejects(convolve([[frame(0)], [frame(0, true)]], argument, new MediaBudgetTracker()), /convolve:/);
  }
  for (const argument of ["shortest=0", "eof_action=repeat"]) {
    await assert.rejects(convolve([[frame(0), frame(1)], [frame(0, true)]], argument, new MediaBudgetTracker()), /matching frame counts/);
  }
});
