import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { pseudocolor } from "./pseudocolor.js";

function frame(width = 32, height = 32) {
  const pixels = new Uint8Array(width * height * 4).fill(100);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 79, colorspace: 5, fullRange: 0 } };
}

it("reserves lookup tables and retained frames and releases scratch", async () => {
  const source = frame(), bytes = source.data.length * 2;
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 1024 + bytes * 2 });
  const output = await pseudocolor([source, source], "c0=255-val:opacity=0.5", budget);
  assert.equal(budget.getStats().peakMemoryBytes, 1024 + bytes * 2);
  assert.equal(budget.getStats().currentMemoryBytes, bytes * 2);
  for (const result of output) {
    assert.equal(result.ptsSeconds, source.ptsSeconds);
    assert.equal(result.durationSeconds, source.durationSeconds);
    assert.equal(result.native!.rgba, result.data);
    assert.equal(result.native!.colorspace, source.native.colorspace);
    assert.equal(result.native!.pixels[0], 127);
  }
  assert.notEqual(output[0]!.native!.pixels, output[1]!.native!.pixels);
  assert.deepEqual(source.native.pixels, new Uint8Array(source.native.pixels.length).fill(100));
});

it("rejects allocations before use and restores prior reservations on failure", async () => {
  const source = frame(), bytes = source.data.length * 2;
  for (const limit of [1023, 1024 + bytes - 1, 1024 + bytes * 2 - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: limit + 200 });
    budget.allocateMemory(200);
    await assert.rejects(pseudocolor([source, source], "", budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("checks sample work and yields for cancellation inside frames", async () => {
  for (const cancel of [false, true]) {
    const source = frame(128, 128), budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop pseudocolor samples");
    let checks = 0;
    budget.checkCpu = () => {
      if (++checks === 7) {
        if (cancel) setImmediate(() => controller.abort(reason));
        else throw reason;
      }
    };
    await assert.rejects(pseudocolor([source], "", budget, controller.signal), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
    assert.deepEqual(source.native.pixels, new Uint8Array(source.native.pixels.length).fill(100));
  }
});

it("rejects invalid options and unsupported or stale pixels", async () => {
  for (const option of ["i=-1", "i=4", "i=0.5", "opacity=-0.1", "opacity=1.1", "opacity=", "unknown=1", "c0=unknown"]) {
    await assert.rejects(pseudocolor([frame()], option, new MediaBudgetTracker()), /pseudocolor:/);
  }
  const source = frame();
  for (const input of [{ ...source, data: source.data.slice() },
    { ...source, native: { ...source.native, format: 0 } },
    { ...source, native: { ...source.native, pixels: source.native.pixels.subarray(1) } }]) {
    await assert.rejects(pseudocolor([input], "", new MediaBudgetTracker()), /pseudocolor:/);
  }
});
