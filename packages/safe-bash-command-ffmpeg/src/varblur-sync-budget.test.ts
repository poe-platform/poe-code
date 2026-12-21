import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { varblur } from "./varblur.js";

function frames(rate: number, count = 4) {
  return Array.from({ length: count }, (_, index) => {
    const pixels = Uint8Array.from({ length: 192 }, (_, i) => (i * 17 + index * 53) % 256);
    const data = new Uint8Array(256);
    return { width: 8, height: 8, data, ptsSeconds: index / rate, durationSeconds: 1 / rate, keyframe: true,
      native: { width: 8, height: 8, rgba: data, pixels, format: 5, colorspace: 5, fullRange: 0 } };
  });
}

it("pairs preceding or nearest maps, retaining earlier midpoint ties and final main timing", async () => {
  for (const [mode, paired] of [["", [0, 0, 1, 2, 3]], [":ts_sync_mode=default", [0, 0, 1, 2, 3]],
    [":ts_sync_mode=nearest", [0, 1, 1, 2, 3]], [":ts_sync_mode=1", [0, 1, 1, 2, 3]]] as const) {
    const main = frames(4), maps = frames(3);
    const before = [...main, ...maps].map(frame => frame.native.pixels.slice());
    const output = await varblur(main, maps, `min_r=0:max_r=2${mode}`, new MediaBudgetTracker());
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75, 1]);
    assert.deepEqual(output.map(frame => frame.durationSeconds), Array(5).fill(0.25));
    for (const [index, map] of paired.entries()) {
      const source = main[Math.min(index, 3)]!;
      const reference = { ...maps[map]!, ptsSeconds: source.ptsSeconds, durationSeconds: source.durationSeconds };
      const [expected] = await varblur([source], [reference], "min_r=0:max_r=2", new MediaBudgetTracker());
      assert.deepEqual(output[index]!.native!.pixels, expected!.native!.pixels);
    }
    assert.deepEqual([...main, ...maps].map(frame => frame.native.pixels), before);
    assert.deepEqual(main.map(frame => frame.ptsSeconds), [0, 0.25, 0.5, 0.75]);
  }
});

it("stops at the last map timestamp for unequal frame rates", async () => {
  for (const option of ["shortest=1", "eof_action=endall"]) {
    const output = await varblur(frames(4), frames(2, 2), option, new MediaBudgetTracker());
    assert.deepEqual(output.map(frame => frame.ptsSeconds), [0, 0.25, 0.5]);
  }
});

it("bounds the additional transformed frame and scratch before allocating", async () => {
  const caller = 17, retained = 5 * 64 * 7, peak = caller + retained + 64 * 14 + 128;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: peak });
  budget.allocateMemory(caller);
  await varblur(frames(4), frames(3), "", budget);
  assert.equal(budget.getStats().peakMemoryBytes, peak);
  assert.equal(budget.getStats().currentMemoryBytes, caller + retained);
  for (const limits of [{ maxMemoryBytes: peak - 1 }, { maxFrames: 4 }]) {
    const limited = new MediaBudgetTracker(limits);
    limited.allocateMemory(caller);
    await assert.rejects(varblur(frames(4), frames(3), "", limited), /maxMemoryBytes|maxFrames/);
  }
});

it("accounts for repeated frame headers with planes disabled", async () => {
  const main = frames(4), budget = new MediaBudgetTracker({ maxMemoryBytes: 136 });
  const output = await varblur(main, frames(3), "planes=0", budget);
  assert.equal(output.length, 5);
  assert.equal(output[4]!.data, main[3]!.data);
  assert.equal(output[4]!.ptsSeconds, 1);
  assert.equal(budget.getStats().currentMemoryBytes, 136);
  await assert.rejects(varblur(main, frames(3), "planes=0", new MediaBudgetTracker({ maxMemoryBytes: 135 })), /maxMemoryBytes/);
});

it("checks CPU and cancellation while scanning map timestamps", async () => {
  for (const cancel of [false, true]) {
    const main = [{ ...frames(1)[0]!, ptsSeconds: 100 }], maps = frames(100, 5000);
    const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("stop map scan");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks !== 2) return;
      if (cancel) controller.abort(reason);
      else throw reason;
    };
    await assert.rejects(varblur(main, maps, "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("rejects invalid timestamp modes", async () => {
  for (const mode of ["unknown", "", "-1", "2", "0.5"]) {
    await assert.rejects(varblur(frames(4), frames(3), `ts_sync_mode=${mode}`, new MediaBudgetTracker()), /varblur:/);
  }
});
