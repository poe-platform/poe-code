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

for (const pass of ["eof_action=pass", "eof_action=2", "repeatlast=0"]) {
  it(`deconvolve ${pass} transforms two frames then retains main frames without copying`, async () => {
    const main = Array.from({ length: 4 }, (_, i) => frame(i)), impulses = [frame(0, true), frame(1, true)];
    const originals = main.map(input => input.native.pixels.slice());
    const caller = 17, bytes = 64 * 7, scratch = 64 * 14 + 128;
    const budget = new MediaBudgetTracker({ maxFrames: 2, maxMemoryBytes: caller + 2 * bytes + scratch });
    budget.allocateMemory(caller);
    const output = await convolve([main, impulses], `impulse=all:noise=1:${pass}`, budget, undefined, "deconvolve");
    assert.equal(output.length, 4);
    for (let index = 0; index < 2; index++) {
      const result = output[index]!;
      for (let plane = 0; plane < 3; plane++) for (let y = 0; y < 8; y++) for (let x = 0; x < 8; x++) {
        assert.equal(result.native!.pixels[plane * 64 + y * 8 + x],
          Math.trunc(originals[index]![plane * 64 + y * 8 + (x + index) % 8]! / 2));
      }
      assert.equal(result.ptsSeconds, index / 4);
      assert.equal(result.durationSeconds, 0.25);
    }
    assert.equal(output[2], main[2]);
    assert.equal(output[3], main[3]);
    assert.deepEqual(main.map(input => input.native.pixels), originals);
    assert.equal(budget.getStats().peakMemoryBytes, caller + 2 * bytes + scratch);
    assert.equal(budget.getStats().currentMemoryBytes, caller + 2 * bytes);

    const limited = new MediaBudgetTracker({ maxMemoryBytes: caller + 2 * bytes + scratch - 1 });
    limited.allocateMemory(caller);
    await assert.rejects(convolve([main, impulses], pass, limited, undefined, "deconvolve"), { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, caller);
  });
}

it("deconvolve checks work and cancellation after secondary EOF and releases transformed frames", async () => {
  for (const pass of ["eof_action=pass", "repeatlast=0"]) for (const abort of [false, true]) {
    const main = [frame(0), frame(1), frame(2), frame(3)], impulses = [frame(0, true), frame(1, true)];
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("pass stopped");
    budget.allocateMemory(17);
    // Accessing the first bypass frame happens immediately before its work check.
    Object.defineProperty(main, 2, { get() {
      if (abort) controller.abort(reason);
      else budget.checkCpu = () => { throw reason; };
      return frame(2);
    } });
    await assert.rejects(convolve([main, impulses], pass, budget, controller.signal, "deconvolve"), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 17);
  }
});
