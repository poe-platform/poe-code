import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { convolve } from "./convolve.js";

function frames(rate: number, impulse = false, count = 4) {
  return Array.from({ length: count }, (_, index) => {
    const data = new Uint8Array(256), pixels = new Uint8Array(192);
    if (impulse) {
      for (let plane = 0; plane < 3; plane++) pixels[plane * 64 + 36 + index % 4] = 128;
    } else {
      for (let i = 0; i < pixels.length; i++) pixels[i] = (i + index * 13) % 251;
    }
    return { width: 8, height: 8, data, ptsSeconds: index / rate, durationSeconds: 1 / rate, keyframe: true,
      native: { width: 8, height: 8, rgba: data, pixels, format: 5, colorspace: 5, fullRange: 0 } };
  });
}

it("pairs preceding or nearest impulses, keeping earlier midpoint ties and repeating the final main frame", async () => {
  for (const [mode, paired] of [["", [0, 0, 1, 2, 3]], [":ts_sync_mode=default", [0, 0, 1, 2, 3]],
    [":ts_sync_mode=nearest", [0, 1, 1, 2, 3]], [":ts_sync_mode=1", [0, 1, 1, 2, 3]]] as const) {
    const main = frames(4), impulses = frames(3, true);
    const before = [...main, ...impulses].map(frame => frame.native.pixels.slice());
    const output = await convolve([main, impulses], `noise=0${mode}`, new MediaBudgetTracker());
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
    assert.deepEqual(output.map(frame => frame.durationSeconds), Array(5).fill(0.25));
    for (const [index, shift] of paired.entries()) {
      const source = main[Math.min(index, 3)]!.native.pixels;
      const expected = source.map((_, i) => source[Math.floor(i / 8) * 8 + (i % 8 - shift + 8) % 8]!);
      assert.deepEqual(output[index]!.native!.pixels, expected);
    }
    assert.deepEqual([...main, ...impulses].map(frame => frame.native.pixels), before);
    assert.deepEqual(main.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75]);
  }
});

it("applies EOF policies at impulse timestamps even when input frame rates differ", async () => {
  const main = frames(4), impulses = frames(2, true, 2);
  for (const option of ["shortest=1", "eof_action=endall"]) {
    const output = await convolve([main, impulses], option, new MediaBudgetTracker());
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5]);
  }
  for (const option of ["repeatlast=0", "eof_action=pass"]) {
    const output = await convolve([main, impulses], option, new MediaBudgetTracker());
    assert.equal(output.length, 4);
    assert.notEqual(output[2], main[2]);
    assert.equal(output[3], main[3]);
  }
});

it("bounds the extra transformed frame and scratch before allocation, preserving caller reservations", async () => {
  const bytes = 64 * 7, scratch = 64 * 14 + 128, caller = 17;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: caller + 5 * bytes + scratch });
  budget.allocateMemory(caller);
  await convolve([frames(4), frames(3, true)], "", budget);
  assert.equal(budget.getStats().peakMemoryBytes, caller + 5 * bytes + scratch);
  assert.equal(budget.getStats().currentMemoryBytes, caller + 5 * bytes);
  for (const limits of [{ maxMemoryBytes: caller + 5 * bytes + scratch - 1 }, { maxFrames: 4 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(caller);
    await assert.rejects(convolve([frames(4), frames(3, true)], "", limited), /maxMemoryBytes|maxFrames/);
    assert.equal(limited.getStats().currentMemoryBytes, caller);
  }
});

it("bounds repeated frame headers when planes are disabled", async () => {
  const main = frames(4), impulses = frames(3, true), budget = new MediaBudgetTracker({ maxMemoryBytes: 136 });
  const output = await convolve([main, impulses], "planes=0", budget);
  assert.equal(output.length, 5);
  assert.equal(output[4]!.data, main[3]!.data);
  assert.equal(output[4]!.ptsSeconds, 1);
  assert.equal(budget.getStats().currentMemoryBytes, 136);
  const limited = new MediaBudgetTracker({ maxMemoryBytes: 135 });
  await assert.rejects(convolve([main, impulses], "planes=0", limited), /maxMemoryBytes/);
  assert.equal(limited.getStats().currentMemoryBytes, 0);
});

it("checks work and cancellation while scanning many impulse timestamps", async () => {
  for (const cancel of [false, true]) {
    const main = [{ ...frames(1)[0]!, ptsSeconds: 100 }], impulses = frames(100, true, 5000);
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop timestamp scan");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 2) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
    };
    await assert.rejects(convolve([main, impulses], "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects invalid timestamp modes", async () => {
  for (const mode of ["unknown", "", "-1", "2", "0.5"]) {
    await assert.rejects(convolve([frames(4), frames(3, true)], `ts_sync_mode=${mode}`, new MediaBudgetTracker()), /convolve:/);
  }
});
