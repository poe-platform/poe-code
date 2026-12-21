import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { convolve } from "./convolve.js";

function frame(index: number, impulse = false) {
  const width = 8, height = 8, data = new Uint8Array(256), pixels = new Uint8Array(192);
  if (impulse) {
    for (let plane = 0; plane < 3; plane++) pixels[plane * 64 + 36 + index] = 128;
  } else {
    for (let i = 0; i < pixels.length; i++) pixels[i] = (i + index * 13) % 251;
  }
  return { width, height, data, ptsSeconds: index / 4, durationSeconds: 0.25, keyframe: true,
    native: { width, height, rgba: data, pixels, format: 5, colorspace: 5, fullRange: 0 } };
}

it("repeats the final impulse by default and explicitly, preserving main timing and inputs", async () => {
  const main = Array.from({ length: 4 }, (_, index) => frame(index));
  const impulses = [frame(0, true), frame(1, true)];
  const before = [...main, ...impulses].map(input => input.native.pixels.slice());
  for (const mode of ["", ":eof_action=repeat", ":eof_action=0", ":shortest=0"]) {
    const outputs = await convolve([main, impulses], `noise=0${mode}`, new MediaBudgetTracker());
    assert.equal(outputs.length, 4);
    for (const [index, output] of outputs.entries()) {
      const expected = main[index]!.native.pixels.map((_, i) => {
        const row = Math.floor(i / 8) * 8;
        return main[index]!.native.pixels[row + (i % 8 + (index ? 7 : 0)) % 8]!;
      });
      assert.deepEqual(output.native!.pixels, expected);
      assert.equal(output.ptsSeconds, index / 4);
      assert.equal(output.durationSeconds, 0.25);
    }
  }
  assert.deepEqual([...main, ...impulses].map(input => input.native.pixels), before);
  const outputs = await convolve([main.slice(0, 1), impulses], "noise=0", new MediaBudgetTracker());
  assert.equal(outputs.length, 2);
  assert.deepEqual(outputs.map(frame => frame.ptsSeconds), [0, 0.25]);
});

it("bounds all repeated outputs plus scratch and releases only its own reservations on failure", async () => {
  const main = Array.from({ length: 4 }, (_, index) => frame(index));
  const impulses = [frame(0, true), frame(1, true)];
  const bytes = 64 * 7, scratch = 64 * 14 + 128, caller = 17;
  for (const maxMemoryBytes of [caller + 3 * bytes - 1, caller + 4 * bytes + scratch - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(caller);
    await assert.rejects(convolve([main, impulses], "eof_action=repeat", budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, caller);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: caller + 4 * bytes + scratch });
  budget.allocateMemory(caller);
  await convolve([main, impulses], "eof_action=repeat", budget);
  assert.equal(budget.getStats().peakMemoryBytes, caller + 4 * bytes + scratch);
  assert.equal(budget.getStats().currentMemoryBytes, caller + 4 * bytes);
});

it("meters work and observes cancellation while transforming a repeated impulse", async () => {
  for (const abort of [false, true]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop repeat");
    let frames = 0, checks = 0;
    budget.recordFrame = () => { frames++; };
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => {
      if (frames === 3 && ++checks === 2) {
        if (abort) timer = setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    budget.allocateMemory(17);
    try {
      await assert.rejects(convolve([
        Array.from({ length: 4 }, (_, index) => frame(index)), [frame(0, true), frame(1, true)]
      ], "eof_action=repeat", budget, controller.signal), error => error === reason);
      assert.equal(frames, 3);
      assert.equal(budget.getStats().currentMemoryBytes, 17);
    } finally { clearImmediate(timer); }
  }
});
