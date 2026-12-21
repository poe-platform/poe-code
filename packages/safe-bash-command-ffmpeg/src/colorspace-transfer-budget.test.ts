import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { colorspace } from "./colorspace.js";

const options = "ispace=bt709:space=bt709:irange=tv:range=tv:iprimaries=bt709:primaries=bt709:itrc=bt709:trc=linear:format=yuv444p:fast=0";
function frame(width = 8, height = 6) {
  const data = new Uint8Array(width * height * 4);
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { width, height, pixels, rgba: data, format: 5, fullRange: 0, colorspace: 1 } };
}

it("retains only output frames after releasing the shared transfer table", async () => {
  const source = frame(), before = source.native.pixels.slice(), budget = new MediaBudgetTracker();
  const output = await colorspace([source, source], options, budget);
  assert.equal(output.length, 2);
  assert.equal(budget.getStats().currentMemoryBytes, 2 * 8 * 6 * 7);
  assert.deepEqual(source.native.pixels, before);
  assert.equal(output[0]!.native!.rgba, output[0]!.data);
});

it("fast=1 bypasses transfer work and its table reservation", async () => {
  const source = frame(), budget = new MediaBudgetTracker({ maxMemoryBytes: 4096 });
  const [output] = await colorspace([source], options.replace("fast=0", "fast=1"), budget);
  assert.deepEqual(output!.native!.pixels, source.native.pixels);
  assert.equal(budget.getStats().currentMemoryBytes, 8 * 6 * 7);
});

it("cleans up failed transfer table and output allocations without releasing input memory", async () => {
  for (const maxMemoryBytes of [201, 200 + 65536, 200 + 65536 + 8 * 6 * 7]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    budget.allocateMemory(200);
    await assert.rejects(colorspace([frame(), frame()], options, budget), /maxMemoryBytes/);
    assert.equal(budget.getStats().currentMemoryBytes, 200);
  }
});

for (const during of ["table", "pixels"] as const) {
  it(`honors CPU limits and cancellation during transfer ${during}`, async () => {
    for (const abort of [false, true]) {
      const source = frame(128, 128), budget = new MediaBudgetTracker(), controller = new AbortController();
      const reason = new Error("stop transfer");
      budget.allocateMemory(200);
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === (during === "table" ? 3 : 36)) {
          if (abort) setImmediate(() => controller.abort(reason));
          else throw reason;
        }
      };
      await assert.rejects(colorspace([source], options, budget, controller.signal), error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 200);
    }
  });
}
