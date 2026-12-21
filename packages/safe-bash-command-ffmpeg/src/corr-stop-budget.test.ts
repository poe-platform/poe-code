import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { corr } from "./corr.js";

function frame(width = 128, height = 64) {
  const pixels = Uint8Array.from({ length: width * height * 3 }, (_, i) => i % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 0, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

for (const argument of ["shortest=1", "eof_action=endall", "shortest=0:eof_action=endall", "shortest=yes", "shortest=1:eof_action=repeat", "eof_action=repeat:shortest=1"]) {
  it(`stops at either EOF without copying pixels: ${argument}`, async () => {
    const first = frame(8, 8), second = { ...first, ptsSeconds: 0.25 };
    for (const [main, reference] of [
      [[first, second], [first]], [[first], [first, second]], [[first], []], [[], [first]]
    ]) {
      const budget = new MediaBudgetTracker({ maxMemoryBytes: 1024 });
      const length = main!.length;
      const output = await corr(main!, reference!, argument, budget);
      assert.equal(output.length, Math.min(length, reference!.length));
      assert.equal(main!.length, length);
      assert.equal(budget.getStats().currentMemoryBytes, output.length * 1024);
      if (output.length) {
        assert.equal(output[0]!.native, first.native);
        assert.equal(output[0]!.data, first.data);
      }
    }
  });
}

it("validates stopping options", async () => {
  const input = frame();
  for (const [argument, message] of [
    ["shortest=2", "shortest"], ["eof_action=invalid", "options"],
    ["shortest=0", "frame counts"], ["shortest=1:shortest=0", "frame counts"]
  ]) {
    await assert.rejects(corr([input], [], argument!, new MediaBudgetTracker()),
      error => error instanceof Error && error.message.includes(message!));
  }
});

it("checks CPU and cancellation inside every plane and releases metadata", async () => {
  const input = frame();
  for (const stop of [2, 4, 6, 10]) {
    for (const cancel of [false, true]) {
      const controller = new AbortController(), reason = new Error("stop corr");
      const budget = new MediaBudgetTracker();
      let checks = 0;
      budget.checkCpu = () => {
        if (++checks === stop) {
          if (cancel) controller.abort(reason);
          else throw reason;
        }
      };
      await assert.rejects(corr([input, input, input], [input, input], "shortest=1", budget, controller.signal), error => error === reason);
      assert.equal(checks, stop);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    }
  }
});

it("yields to cancellation during a large frame comparison", async () => {
  const input = frame(512, 512), controller = new AbortController(), reason = new Error("cancel corr");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 2) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(corr([input], [input], "eof_action=endall", budget, controller.signal), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
