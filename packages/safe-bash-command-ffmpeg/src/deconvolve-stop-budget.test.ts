import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { convolve } from "./convolve.js";

function frame(index: number, impulse = false) {
  const width = 8, height = 8, data = new Uint8Array(256), pixels = new Uint8Array(192);
  for (let plane = 0; plane < 3; plane++) {
    if (impulse) pixels[plane * 64 + 36 + index] = [1, 128, 255][plane]!;
    else for (let i = 0; i < 64; i++) pixels[plane * 64 + i] = i + plane * 64 + index;
  }
  return { width, height, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
    native: { width, height, rgba: data, pixels, format: 5, colorspace: 5, fullRange: 0 } };
}

for (const stop of ["shortest=1", "eof_action=endall", "eof_action=1"]) {
  it(`deconvolve ${stop} stops at either input after transforming two frames`, async () => {
    for (const [mainLength, impulseLength] of [[4, 2], [2, 4]] as const) {
      const main = Array.from({ length: mainLength }, (_, i) => frame(i));
      const impulses = Array.from({ length: impulseLength }, (_, i) => frame(i, true));
      const originals = main.map(input => input.native.pixels.slice());
      const budget = new MediaBudgetTracker({ maxFrames: 2 });
      const output = await convolve([main, impulses], `impulse=all:noise=1:${stop}`, budget, undefined, "deconvolve");
      assert.equal(output.length, 2);
      for (const [index, result] of output.entries()) {
        for (let plane = 0; plane < 3; plane++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
          assert.equal(result.native!.pixels[plane * 64 + y * 8 + x],
            Math.trunc(originals[index]![plane * 64 + y * 8 + (x + index) % 8]! / 2));
        }
        assert.equal(result.ptsSeconds, index / 4);
        assert.equal(result.durationSeconds, 0.25);
      }
      assert.deepEqual(main.map(input => input.native.pixels), originals);
    }
  });
}

it("deconvolve stop modes reserve only emitted frames and release storage on failure", async () => {
  const main = [frame(0), frame(1), frame(2)], impulses = [frame(0, true), frame(1, true)];
  const bytes = 64 * 7, scratch = 64 * 14 + 128, caller = 17;
  for (const stop of ["shortest=1", "eof_action=endall"]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: caller + 2 * bytes + scratch });
    budget.allocateMemory(caller);
    assert.equal((await convolve([main, impulses], stop, budget, undefined, "deconvolve")).length, 2);
    assert.equal(budget.getStats().peakMemoryBytes, caller + 2 * bytes + scratch);
    assert.equal(budget.getStats().currentMemoryBytes, caller + 2 * bytes);
    const limited = new MediaBudgetTracker({ maxMemoryBytes: caller + 2 * bytes + scratch - 1 });
    limited.allocateMemory(caller);
    await assert.rejects(convolve([main, impulses], stop, limited, undefined, "deconvolve"), { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, caller);
    for (const abort of [false, true]) {
      const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop");
      budget.allocateMemory(caller);
      let frames = 0;
      budget.recordFrame = () => {
        if (++frames === 2) {
          if (abort) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(convolve([main, impulses], stop, budget, controller.signal, "deconvolve"), error => error === reason);
      assert.equal(frames, 2);
      assert.equal(budget.getStats().currentMemoryBytes, caller);
    }
  }
});
