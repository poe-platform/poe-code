import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { coverRect } from "./cover-rect.js";

function frame(width = 16, height = 16) {
  const pixels = Uint8Array.from({ length: width * height * 3 / 2 }, (_, i) => (i * i + 37 * i) % 256);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    filterMetadata: { origin: "retained", "lavfi.rect.x": "2", "lavfi.rect.y": "2",
      "lavfi.rect.w": String(width - 4), "lavfi.rect.h": String(height - 4) },
    native: { pixels, rgba: data, width, height, format: 0, colorspace: 0, fullRange: 0 } };
}
const read = async () => { throw new Error("blur must not read a cover image"); };
async function collect(frames: ReturnType<typeof coverRect>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}

it("defaults to blur, retains metadata and timing, and does not mutate the input", async () => {
  const input = frame();
  const original = input.native.pixels.slice();
  const budget = new MediaBudgetTracker();
  const [output] = await collect(coverRect([input], "", budget, read));
  assert.deepEqual(input.native.pixels, original);
  assert.notDeepEqual(output!.native!.pixels, original);
  assert.equal(output!.filterMetadata, input.filterMetadata);
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.equal(budget.getStats().currentMemoryBytes, input.data.length + original.length);
});

it("passes through frames without complete rectangle metadata", async () => {
  const input = { ...frame(), filterMetadata: { origin: "retained" } };
  const budget = new MediaBudgetTracker();
  assert.equal((await collect(coverRect([input], "mode=blur", budget, read)))[0], input);
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("reserves frame and conversion scratch before allocating and releases failed reservations", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker({ maxMemoryBytes: input.data.length + input.native.pixels.length });
  await assert.rejects(collect(coverRect([input], "mode=blur", budget, read)), { limitName: "maxMemoryBytes" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("enforces pixel limits before allocating output", async () => {
  const budget = new MediaBudgetTracker({ maxPixelsPerFrame: 255 });
  await assert.rejects(collect(coverRect([frame()], "mode=blur", budget, read)), { limitName: "maxPixelsPerFrame" });
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("checks CPU while copying, blending and regenerating RGBA and releases unfinished output", async () => {
  for (const stop of [4, 30, 65]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("stop pixel work");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(collect(coverRect([frame(256, 256)], "mode=blur", budget, read)), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("cooperatively cancels during blending and releases unfinished output", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel rectangle blur");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 30) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(coverRect([frame(256, 256)], "mode=blur", budget, read, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
