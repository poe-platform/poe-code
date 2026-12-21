import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { msad } from "./msad.js";

function frame(width = 128, height = 64) {
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

it("normalizes absolute sample differences per plane and preserves input pixels, timing and metadata", async () => {
  const main = { ...frame(2, 1), filterMetadata: { retained: "yes" } }, other = frame(2, 1);
  main.native.pixels.set([0, 2, 3, 3, 255, 1]);
  other.native.pixels.set([0, 0, 3, 3, 0, 0]);
  const [output] = await msad([main], [other], "", new MediaBudgetTracker());
  assert.equal(output!.data, main.data);
  assert.equal(output!.native, main.native);
  assert.equal(output!.ptsSeconds, main.ptsSeconds);
  assert.equal(output!.durationSeconds, main.durationSeconds);
  assert.deepEqual(output!.filterMetadata, {
    retained: "yes", "lavfi.msad.msad.Y": "0.003922", "lavfi.msad.msad.U": "0.000000",
    "lavfi.msad.msad.V": "0.501961", "lavfi.msad.msad_avg": "0.168627"
  });
  assert.deepEqual(main.filterMetadata, { retained: "yes" });
});

it("supports identical grayscale inputs with a single plane score", async () => {
  const input = frame(2, 1);
  input.native.format = 8;
  input.native.pixels = input.native.pixels.subarray(0, 2);
  const [output] = await msad([input], [input], "", new MediaBudgetTracker());
  assert.deepEqual(output!.filterMetadata, {
    "lavfi.msad.msad.Y": "0.000000", "lavfi.msad.msad_avg": "0.000000"
  });
});

it("rejects unsupported options and mismatched frames", async () => {
  const input = frame();
  for (const [other, argument, message] of [
    [[input], "unknown=1", "options"],
    [[], "", "frame counts"],
    [[frame(64, 32)], "", "dimensions"],
    [[{ ...input, ptsSeconds: 0.25 }], "", "timestamps"],
    [[{ ...input, durationSeconds: 0.5 }], "", "timestamps"],
    [[{ ...input, native: { ...input.native, format: 2 } }], "", "native"],
    [[{ ...input, native: { ...input.native, rgba: new Uint8Array(0) } }], "", "native"]
  ] as const) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(msad([input], [...other], argument, budget),
      error => error instanceof Error && error.message.includes(message));
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("accounts for retained metadata without allocating pixel buffers and releases failed reservations", async () => {
  const input = frame(512, 512);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2048 });
  const output = await msad([input], [input], "", budget);
  assert.equal(output[0]!.native, input.native);
  assert.ok(budget.getStats().currentMemoryBytes > 0);
  assert.ok(budget.getStats().peakMemoryBytes <= 2048);
  const limited = new MediaBudgetTracker({ maxMemoryBytes: 1500 });
  await assert.rejects(msad([input, input], [input, input], "", limited), /maxMemoryBytes/);
  assert.equal(limited.getStats().currentMemoryBytes, 0);
});

it("checks CPU and cancellation while comparing every plane", async () => {
  const input = frame();
  for (const stop of [2, 4, 6]) {
    for (const cancel of [false, true]) {
      const controller = new AbortController(), reason = new Error("stop msad");
      const budget = new MediaBudgetTracker();
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === stop) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(msad([input], [input], "", budget, controller.signal), error => error === reason);
      assert.equal(checks, stop);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  }
});

it("yields to cancellation during a large frame comparison", async () => {
  const input = frame(512, 512), controller = new AbortController(), reason = new Error("cancel msad");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(msad([input], [input], "", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
