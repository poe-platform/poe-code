import assert from "node:assert/strict";
import { it } from "node:test";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { findRect } from "./find-rect.js";

const object = Buffer.concat([Buffer.from("P5\n2 2\n255\n"), Buffer.from([10, 70, 180, 240])]);
const read = async () => object;
function frame(width = 8, height = 8) {
  const pixels = new Uint8Array(width * height);
  pixels.set([10, 70], width + 2);
  pixels.set([180, 240], 2 * width + 2);
  const data = new Uint8Array(width * height * 4);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    filterMetadata: { origin: "retained" },
    native: { pixels, rgba: data, width, height, format: 0, colorspace: 0, fullRange: 0 } };
}
async function collect(frames: ReturnType<typeof findRect>) {
  const output = [];
  for await (const frame of frames) output.push(frame);
  return output;
}
const box = "object=/obj:mipmaps=1:threshold=0:xmin=2:xmax=2:ymin=1:ymax=1";

it("searches one inclusive position and preserves pixels, timing and upstream metadata", async () => {
  const input = frame();
  const budget = new MediaBudgetTracker();
  const [output] = await collect(findRect([input], box, "yuv420p", budget, read));
  assert.equal(output!.data, input.data);
  assert.equal(output!.native, input.native);
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.deepEqual(output!.filterMetadata, { origin: "retained", "lavfi.rect.w": "2", "lavfi.rect.h": "2",
    "lavfi.rect.x": "2", "lavfi.rect.y": "1", "lavfi.rect.score": "0.000000" });
  assert.equal(budget.getStats().currentMemoryBytes, 784);
});

it("retains unmatched frames and empty search boxes without inventing metadata", async () => {
  const input = frame();
  for (const bounds of [":xmin=3:xmax=3:ymin=1:ymax=1", ":xmin=7", ":ymin=7", ":xmin=4:xmax=2"]) {
    const output = await collect(findRect([input], `object=/obj:mipmaps=1:threshold=0${bounds}`,
      "yuv420p", new MediaBudgetTracker(), read));
    assert.equal(output[0], input);
  }
});

it("reserves reference, frame pyramid and metadata memory and releases failed reservations", async () => {
  for (const [argument, maxMemoryBytes] of [[box, 3], [box, 787], ["object=/obj:mipmaps=2", 4],
    ["object=/obj:mipmaps=2", 20]] as const) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes });
    await assert.rejects(collect(findRect([frame()], argument, "yuv420p", budget, read)), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("enforces the reference pixel limit before copying its raster", async () => {
  const budget = new MediaBudgetTracker({ maxPixelsPerFrame: 3 });
  await assert.rejects(collect(findRect([frame()], box, "yuv420p", budget, read)), { limitName: "maxPixelsPerFrame" });
  assert.equal(budget.getStats().peakMemoryBytes, 0);
});

it("checks CPU incrementally through both pixel downsampling and candidate search", async () => {
  for (const mipmaps of [1, 3]) for (const stop of [4, 6, 9]) {
    const budget = new MediaBudgetTracker();
    const reason = new Error("stop search");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(collect(findRect([frame(256, 256)], `object=/obj:mipmaps=${mipmaps}`,
      "yuv420p", budget, read)), error => error === reason);
    assert.equal(checks, stop);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("cooperatively cancels search and releases both pyramids", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel search");
  const budget = new MediaBudgetTracker();
  let checks = 0;
  budget.checkCpu = () => { if (++checks === 5) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(findRect([frame(256, 256)], "object=/obj:mipmaps=2", "yuv420p",
    budget, read, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases scratch storage when downstream closes the filter", async () => {
  const budget = new MediaBudgetTracker();
  const frames = findRect([frame(), frame()], "object=/obj:mipmaps=2", "yuv420p", budget, read);
  await frames.next();
  await frames.return(undefined);
  assert.equal(budget.getStats().currentMemoryBytes, 784);
});

it("rejects invalid options and truncated or oversized references", async () => {
  for (const argument of ["", "object=/obj:xmin=-1", "object=/obj:mipmaps=0", "object=/obj:threshold=2", "object=/obj:unknown=1"]) {
    await assert.rejects(collect(findRect([frame()], argument, "yuv420p", new MediaBudgetTracker(), read)), /find_rect:/);
  }
  for (const bytes of [object.subarray(0, object.length - 1), Buffer.from("P5\n9 9\n255\n" + "x".repeat(81))]) {
    const budget = new MediaBudgetTracker();
    await assert.rejects(collect(findRect([frame()], box, "yuv420p", budget, async () => bytes)), /find_rect:/);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});
