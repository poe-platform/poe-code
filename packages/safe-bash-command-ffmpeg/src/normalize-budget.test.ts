import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { normalize } from "./normalize.js";

function frame(width = 8, height = 8) {
  const data = new Uint8Array(width * height * 4).fill(128);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    native: { pixels: data, rgba: data, width, height, format: 26, colorspace: 0, fullRange: 0 } };
}

it("reserves scratch and output, releases scratch, and preserves alpha, timing and input", async () => {
  const input = frame();
  for (const maxMemoryBytes of [59, 315]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(normalize([input], "blackpt=0x112233", budget), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 316 });
  const [output] = await normalize([input], "blackpt=0x112233", budget);
  assert.equal(budget.getStats().peakMemoryBytes, 316);
  assert.equal(budget.getStats().currentMemoryBytes, 256);
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.equal(output!.native, undefined);
  assert.ok(input.data.every(value => value === 128));
  assert.ok(output!.data.every((value, index) => value === [18, 34, 52, 128][index % 4]));
});

it("bounds retained outputs and releases them when a later frame exceeds memory", async () => {
  const budget = new MediaBudgetTracker({ maxMemoryBytes: 571 });
  await assert.rejects(normalize([frame(), frame()], "", budget), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

for (const limits of [{ maxFrames: 1 }, { maxPixelsPerFrame: 63 }]) {
  it(`enforces ${Object.keys(limits)[0]} and releases failed output`, async () => {
    const budget = new MediaBudgetTracker(limits);
    await assert.rejects(normalize([frame(), frame()], "", budget), { limitName: Object.keys(limits)[0] });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });
}

for (const phase of ["extrema", "mapping"]) {
  it(`meters CPU during ${phase} and releases failed output`, async () => {
    const budget = new MediaBudgetTracker();
    const reason = new Error("normalize CPU budget");
    let checks = 0;
    const stop = phase === "extrema" ? 10 : 70;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(normalize([frame()], "", budget), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  });

  it(`yields for cancellation during ${phase}`, async () => {
    const budget = new MediaBudgetTracker();
    const controller = new AbortController();
    const reason = new Error("stop normalize");
    let checks = 0;
    let timer: ReturnType<typeof setImmediate> | undefined;
    budget.checkCpu = () => {
      if (++checks === (phase === "extrema" ? 3 : 65539)) timer = setImmediate(() => controller.abort(reason));
    };
    try {
      await assert.rejects(normalize([frame(256, 256)], "", budget, controller.signal), error => error === reason);
      assert.equal(budget.getStats().currentMemoryBytes, 0);
    } finally { clearImmediate(timer); }
  });
}
