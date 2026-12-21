import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { identity } from "./identity.js";

function frame(width = 128, height = 64) {
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

it("counts equal samples per plane and preserves input pixels, timing and metadata", async () => {
  const main = { ...frame(2, 1), filterMetadata: { retained: "yes" } }, other = frame(2, 1);
  main.native.pixels.set([0, 2, 3, 3, 255, 1]);
  other.native.pixels.set([0, 0, 3, 3, 0, 0]);
  const [output] = await identity([main], [other], "", new MediaBudgetTracker());
  assert.equal(output!.data, main.data);
  assert.equal(output!.native, main.native);
  assert.equal(output!.ptsSeconds, main.ptsSeconds);
  assert.equal(output!.durationSeconds, main.durationSeconds);
  assert.deepEqual(output!.filterMetadata, {
    retained: "yes", "lavfi.identity.identity.Y": "0.500000", "lavfi.identity.identity.U": "1.000000",
    "lavfi.identity.identity.V": "0.000000", "lavfi.identity.identity_avg": "0.500000"
  });
  assert.deepEqual(main.filterMetadata, { retained: "yes" });
});

it("supports identical grayscale inputs with a single plane score", async () => {
  const input = frame(2, 1);
  input.native.format = 8;
  input.native.pixels = input.native.pixels.subarray(0, 2);
  const [output] = await identity([input], [input], "", new MediaBudgetTracker());
  assert.deepEqual(output!.filterMetadata, {
    "lavfi.identity.identity.Y": "1.000000", "lavfi.identity.identity_avg": "1.000000"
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
    await assert.rejects(identity([input], [...other], argument, budget),
      error => error instanceof Error && error.message.includes(message));
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("accounts for retained metadata without allocating pixel buffers and releases failed reservations", async () => {
  const input = frame(512, 512);
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 2048 });
  const output = await identity([input], [input], "", budget);
  assert.equal(output[0]!.native, input.native);
  assert.ok(budget.getStats().currentMemoryBytes > 0);
  assert.ok(budget.getStats().peakMemoryBytes <= 2048);
  const limited = new MediaBudgetTracker({ maxMemoryBytes: 1500 });
  await assert.rejects(identity([input, input], [input, input], "", limited), /maxMemoryBytes/);
  assert.equal(limited.getStats().currentMemoryBytes, 0);
});

it("checks CPU and cancellation while comparing every plane", async () => {
  const input = frame();
  for (const stop of [2, 4, 6]) {
    for (const cancel of [false, true]) {
      const controller = new AbortController(), reason = new Error("stop identity");
      const budget = new MediaBudgetTracker();
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === stop) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(identity([input], [input], "", budget, controller.signal), error => error === reason);
      assert.equal(checks, stop);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  }
});

it("yields to cancellation during a large frame comparison", async () => {
  const input = frame(512, 512), controller = new AbortController(), reason = new Error("cancel identity");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(identity([input], [input], "", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const argument of ["shortest=1", "eof_action=endall", "shortest=0:eof_action=endall", "shortest=yes"]) {
  it(`stops identity at either EOF without copying pixels: ${argument}`, async () => {
    const first = frame(8, 8), second = { ...first, ptsSeconds: 0.25 };
    for (const [main, reference] of [
      [[first, second], [first]], [[first], [first, second]], [[first], []], [[], [first]]
    ]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes: 1024 });
      const length = main!.length;
      const output = await identity(main!, reference!, argument, budget);
      assert.equal(output.length, Math.min(length, reference!.length));
      assert.equal(main!.length, length);
      assert.equal(budget.getStats().currentMemoryBytes, output.length * 1024);
      if (output.length) {
        assert.equal(output[0]!.native, first.native);
        assert.equal(output[0]!.data, first.data);
        assert.equal(output[0]!.filterMetadata!["lavfi.identity.identity_avg"], "1.000000");
      }
    }
  });
}

it("validates identity stopping options and keeps disabled shortest strict", async () => {
  const input = frame();
  for (const [argument, message] of [
    ["shortest=2", "shortest"], ["eof_action=invalid", "eof_action"],
    ["shortest=0", "frame counts"], ["shortest=1:shortest=0", "frame counts"]
  ]) {
    await assert.rejects(identity([input], [], argument!, new MediaBudgetTracker()),
      error => error instanceof Error && error.message.includes(message!));
  }
});

it("releases identity stopping metadata when comparison is interrupted", async () => {
  const input = frame(), next = { ...input, ptsSeconds: 0.25 };
  for (const argument of ["shortest=1", "eof_action=endall"]) {
    const budget = new MediaBudgetTracker(), controller = new AbortController();
    const reason = new Error("stop comparison");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 10) controller.abort(reason); };
    await assert.rejects(identity([input, next, next], [input, next], argument, budget, controller.signal),
      error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
