import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createMaskfun } from "./maskfun.js";

function frame(width = 128, height = 128) {
  const pixels = new Uint8Array(width * height * 3).fill(100);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 1 } };
}

it("uses the combined selected-plane average for the whole-frame fill", async () => {
  const input = frame(1, 1);
  input.native.pixels.set([10, 250, 30]);
  for (const [sum, expected] of [[21, [0, 250, 255]], [20, [73, 73, 73]]] as const) {
    const output = await createMaskfun(`low=10:high=25:planes=5:fill=73:sum=${sum}`, "yuv444p", new MediaBudgetTracker())(input);
    assert.deepEqual([...output.native!.pixels], expected);
  }
  for (const planes of [0, 8]) {
    assert.equal(await createMaskfun(`planes=${planes}`, "yuv444p", new MediaBudgetTracker({ maxMemoryBytes: 0 }))(input), input);
  }
});

it("reserves live outputs and conversion scratch, releasing scratch and failed outputs", async () => {
  const input = frame(), retained = input.data.length + input.native.pixels.length;
  const scratch = 4096 * 14 + 128, peak = 2 * retained + scratch;
  for (const maxMemoryBytes of [retained - 1, retained + scratch - 1, peak - 1, peak]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    const filter = createMaskfun("sum=255", "yuv444p", budget);
    if (maxMemoryBytes < retained + scratch) {
      await assert.rejects(filter(input), { limitName: "maxMemoryBytes" });
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    } else {
      await filter(input);
      assert.equal(budget.getStats().currentMemoryBytes, retained);
      if (maxMemoryBytes < peak) {
        await assert.rejects(filter(input), { limitName: "maxMemoryBytes" });
        assert.equal(budget.getStats().currentMemoryBytes, retained);
      } else {
        await filter(input);
        assert.equal(budget.getStats().currentMemoryBytes, 2 * retained);
        assert.equal(budget.getStats().peakMemoryBytes, peak);
      }
    }
  }
});

it("validates native planes and pixel/frame limits before allocation", async () => {
  const input = frame();
  for (const native of [undefined, { ...input.native, rgba: new Uint8Array(1) },
    { ...input.native, pixels: new Uint8Array(1) }, { ...input.native, format: 8 }]) {
    const budget = new MediaBudgetTracker();
    const { native: ignoredNative, ...withoutNative } = input;
    await assert.rejects(createMaskfun("", "yuv444p", budget)(native ? { ...input, native } : withoutNative), /retained yuv444p/);
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
  for (const limits of [{ maxFrames: 0 }, { maxPixelsPerFrame: 1 }]) {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(createMaskfun("", "yuv444p", budget)(input), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().peakMemoryBytes, 0);
  }
});
