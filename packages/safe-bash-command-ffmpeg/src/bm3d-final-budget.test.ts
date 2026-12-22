import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { bm3d } from "./bm3d.js";

function frame(width = 32, height = 32) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => (i * 17 + Math.floor(i / width)) % 256);
  return { width, height, data, ptsSeconds: 0.25, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, fullRange: 0, colorspace: 5 } };
}

it("admits final reference scratch and each retained output under the existing memory budget", async () => {
  const source = frame(), reference = frame(), measured = new MediaBudgetTracker();
  const outputs = await bm3d([source], "block=8:group=4:estim=final", measured, undefined, [reference]);
  const retained = source.width * source.height * 7;
  assert.equal(measured.getStats().currentMemoryBytes, retained);
  assert.equal(outputs[0]!.ptsSeconds, source.ptsSeconds);
  assert.equal(outputs[0]!.durationSeconds, source.durationSeconds);
  assert.equal(outputs[0]!.native!.colorspace, source.native.colorspace);
  assert.equal(outputs[0]!.native!.rgba, outputs[0]!.data);
  const scratch = measured.getStats().peakMemoryBytes - retained;
  for (const maxMemoryBytes of [200 + scratch - 1, 200 + scratch + retained - 1, 200 + scratch + 2 * retained - 1]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(200);
    await assert.rejects(bm3d([source, source], "block=8:group=4:estim=final", budget, undefined, [reference, reference]), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("checks CPU and yields for cancellation inside final transforms and reference block search", async () => {
  for (const options of ["block=8:group=1", "block=8:group=4:range=2147483647"]) {
    for (const cancel of [false, true]) {
      const source = frame(), reference = frame(), budget = new MediaBudgetTracker();
      const controller = new AbortController(), reason = new Error("stop final estimate");
      budget.allocateMemory(200);
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === 12) {
          if (cancel) setImmediate(() => controller.abort(reason));
          else throw reason;
        }
      };
      await assert.rejects(bm3d([source], `${options}:estim=final`, budget, controller.signal, [reference]), error => error === reason);
      assert.ok(checks >= 12);
      assert.equal(budget.getStats().currentMemoryBytes, 200);
    }
  }
});

it("bypasses unselected final planes without allocating scratch or output", async () => {
  const source = frame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 1 });
  assert.deepEqual(await bm3d([source], "estim=final:planes=0", budget, undefined, [frame()]), [source]);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("rejects missing, stale, mismatched and unsynchronized reference frames without leaking reservations", async () => {
  const source = frame(), reference = frame();
  for (const guide of [
    undefined, [], [frame(40, 32)], [{ ...reference, data: reference.data.slice() }],
    [{ ...reference, native: { ...reference.native, format: 8 } }],
    [{ ...reference, ptsSeconds: 0.5 }], [{ ...reference, durationSeconds: 0.5 }]
  ]) {
    const budget = new MediaBudgetTracker();
    budget.allocateMemory(200);
    await assert.rejects(bm3d([source], "block=8:group=4:estim=final", budget, undefined, guide), /bm3d:/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

it("handles zero-noise zero-reference Wiener coefficients without NaN output", async () => {
  const source = frame(), reference = frame();
  reference.native.pixels.fill(0);
  const output = await bm3d([source], "block=8:group=1:sigma=0:estim=final", new MediaBudgetTracker(), undefined, [reference]);
  assert.deepEqual(output[0]!.native!.pixels, source.native.pixels);
});
