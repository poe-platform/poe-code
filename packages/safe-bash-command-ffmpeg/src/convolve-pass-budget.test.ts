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

for (const pass of ["eof_action=pass", "eof_action=2", "repeatlast=0"]) {
  it(`passes remaining main frames unchanged with ${pass}`, async () => {
    const main = [frame(0), frame(1), frame(2), frame(3)], impulses = [frame(0, true), frame(1, true)];
    for (const mode of ["impulse=all", "impulse=first", "planes=0"]) {
      const output = await convolve([main, impulses], `${mode}:noise=0.25:${pass}`, new MediaBudgetTracker());
      assert.equal(output.length, main.length);
      for (let index = 0; index < 2; index++) {
        assert.equal(output[index]!.native!.pixels[0], mode === "planes=0" ? 12 * (index + 1) : 15 * (index + 1));
      }
      assert.equal(output[2], main[2]);
      assert.equal(output[3], main[3]);
      assert.equal((await convolve([main, impulses], `${pass}:shortest=1`, new MediaBudgetTracker())).length, 2);
      assert.equal((await convolve([main.slice(0, 1), impulses], pass, new MediaBudgetTracker())).length, 1);
    }
  });
}

it("reserves only transformed frames and scratch before allocation", async () => {
  const main = [frame(0), frame(1), frame(2), frame(3)], impulses = [frame(0, true), frame(1, true)];
  const caller = 17, bytes = 64 * 7, scratch = 64 * 14 + 128;
  for (const pass of ["eof_action=pass", "repeatlast=0"]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: caller + 2 * bytes + scratch });
    budget.allocateMemory(caller);
    assert.equal((await convolve([main, impulses], pass, budget)).length, 4);
    assert.equal(budget.getStats().peakMemoryBytes, caller + 2 * bytes + scratch);
    assert.equal(budget.getStats().currentMemoryBytes, caller + 2 * bytes);
    const limited = new MediaBudgetTracker({ maxMemoryBytes: caller + 2 * bytes + scratch - 1 });
    limited.allocateMemory(caller);
    await assert.rejects(convolve([main, impulses], pass, limited), { limitName: "maxMemoryBytes" });
    assert.equal(limited.getStats().currentMemoryBytes, caller);
  }
});

it("checks work and cancellation after secondary EOF and releases transformed frames", async () => {
  for (const abort of [false, true]) {
    const main = [frame(0), frame(1), frame(2), frame(3)], impulses = [frame(0, true), frame(1, true)];
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("pass stopped");
    // Accessing the first bypass frame happens immediately before its work check.
    Object.defineProperty(main, 2, { get() {
      if (abort) controller.abort(reason);
      else budget.checkCpu = () => { throw reason; };
      return frame(2);
    } });
    await assert.rejects(convolve([main, impulses], "eof_action=pass", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects invalid pass options", async () => {
  for (const option of ["repeatlast=2", "repeatlast=-1", "repeatlast=0.5", "repeatlast=", "eof_action=3"]) {
    await assert.rejects(convolve([[frame(0)], [frame(0, true)]], option, new MediaBudgetTracker()), /convolve:/);
  }
});
