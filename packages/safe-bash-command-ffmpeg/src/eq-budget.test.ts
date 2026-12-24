import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { createEq } from "./eq.js";

function frame(width = 256, height = 256) {
  const pixels = new Uint8Array(width * height * 3).fill(128);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels, rgba: data, width, height, format: 5, colorspace: 0, fullRange: 0 } };
}

for (const options of ["saturation=0.5", "brightness=0.25", "contrast=1.5"]) {
  it(`admits both retained YUV and refreshed RGB before allocating: ${options}`, async () => {
    const input = frame(8, 6);
    const bytes = input.native.pixels.length + input.data.length;
    await assert.rejects(createEq(options, new MediaBudgetTracker({ maxMemoryBytes: bytes - 1 }))(input),
      { limitName: "maxMemoryBytes" });
    const budget = new MediaBudgetTracker({ maxMemoryBytes: bytes });
    const output = await createEq(options, budget)(input);
    assert.equal(budget.getStats().peakMemoryBytes, bytes);
    assert.equal(output.ptsSeconds, input.ptsSeconds);
    assert.equal(output.durationSeconds, input.durationSeconds);
    assert.equal(output.native!.rgba, output.data);
    assert.notEqual(output.native!.pixels, input.native.pixels);
    assert.ok(input.native.pixels.every(value => value === 128));
  });

  it(`checks CPU while processing the planes: ${options}`, async () => {
    const budget = new MediaBudgetTracker();
    const reason = new Error("eq CPU budget");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === 4) throw reason; };
    await assert.rejects(createEq(options, budget)(frame()), error => error === reason);
    assert.equal(checks, 4);
  });

  it(`yields for cancellation within a frame: ${options}`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop eq");
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => { timer ??= setImmediate(() => controller.abort(reason)); };
    try {
      await assert.rejects(createEq(options, budget, controller.signal)(frame()), error => error === reason);
    } finally { clearImmediate(timer); }
  });
}
