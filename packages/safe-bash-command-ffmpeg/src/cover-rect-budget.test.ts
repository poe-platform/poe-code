import assert from "node:assert/strict";
import { it } from "node:test";
import { encodeJpegImage } from "@poe-code/image-ast/portable";
import { MediaBudgetTracker } from "@poe-code/mp4-ast";
import { coverRect } from "./cover-rect.js";

const jpeg = encodeJpegImage({ width: 3, height: 3, data: new Uint8Array(36).fill(255),
  format: "raw", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: false }, { chromaSubsampling: "4:2:0" });
const read = async () => jpeg;
const options = "cover=/patch.jpg:mode=cover";
function frame(width = 8, height = 8) {
  const data = new Uint8Array(width * height * 4);
  const pixels = new Uint8Array(width * height + 2 * Math.ceil(width / 2) * Math.ceil(height / 2)).fill(10);
  return { width, height, data, ptsSeconds: 1.25, durationSeconds: 0.25, keyframe: true,
    filterMetadata: { "lavfi.rect.x": "2", "lavfi.rect.y": "2", "lavfi.rect.w": "3", "lavfi.rect.h": "3", origin: "retained" },
    native: { pixels, rgba: data, width, height, format: 0, colorspace: 5, fullRange: 0 } };
}
async function collect(frames: ReturnType<typeof coverRect>) {
  const result = [];
  for await (const frame of frames) result.push(frame);
  return result;
}

it("copies odd-sized cover chroma planes and preserves timing, tags and input", async () => {
  const input = frame(), budget = new MediaBudgetTracker();
  const [output] = await collect(coverRect([input], options, budget, read));
  assert.equal(output!.ptsSeconds, input.ptsSeconds);
  assert.equal(output!.durationSeconds, input.durationSeconds);
  assert.deepEqual(output!.filterMetadata, input.filterMetadata);
  assert.ok(input.native.pixels.every(value => value === 10));
  for (let plane = 0; plane < 3; plane++) {
    const stride = plane === 0 ? 8 : 4, size = plane === 0 ? 3 : 2, start = plane === 0 ? 0 : 64 + (plane - 1) * 16;
    const origin = plane === 0 ? 2 : 1;
    for (let y = 0; y < stride; y++) for (let x = 0; x < stride; x++) {
      assert.equal(output!.native!.pixels[start + y * stride + x],
        x >= origin && x < origin + size && y >= origin && y < origin + size ? plane === 0 ? 255 : 128 : 10);
    }
  }
  assert.equal(budget.getStats().currentMemoryBytes, output!.data.length + output!.native!.pixels.length);
});

it("passes missing or malformed rectangle tags through without allocating a frame", async () => {
  for (const value of [undefined, "bad", "2.0", "2e0", "2 "]) {
    const input = { ...frame(), filterMetadata: { ...frame().filterMetadata } as Record<string, string> };
    if (value === undefined) delete input.filterMetadata["lavfi.rect.x"];
    else input.filterMetadata["lavfi.rect.x"] = value;
    const budget = new MediaBudgetTracker();
    const [output] = await collect(coverRect([input], options, budget, read));
    assert.equal(output, input);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("reserves decoder and frame buffers before allocation and releases rejected reservations", async () => {
  for (const limit of [1, 262144 + jpeg.length, 400000]) {
    const budget = new MediaBudgetTracker({ maxMemoryBytes: limit });
    await assert.rejects(collect(coverRect([frame(512, 512)], options, budget, read)), { limitName: "maxMemoryBytes" });
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
  const budget = new MediaBudgetTracker({ maxPixelsPerFrame: 8 });
  await assert.rejects(collect(coverRect([frame()], options, budget, read)), { limitName: "maxPixelsPerFrame" });
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("checks CPU during decoding and frame copying and releases scratch on failure", async () => {
  for (const stop of [4, 15, 100]) {
    const budget = new MediaBudgetTracker(), reason = new Error("stop work");
    let checks = 0;
    budget.checkCpu = () => { if (++checks === stop) throw reason; };
    await assert.rejects(collect(coverRect([frame(512, 512)], options, budget, read)), error => error === reason);
    assert.equal(budget.getStats().currentMemoryBytes, 0);
  }
});

it("cooperatively cancels after reserving a frame and releases its buffers", async () => {
  const budget = new MediaBudgetTracker(), controller = new AbortController(), reason = new Error("cancel copy");
  const allocate = budget.allocateMemory.bind(budget);
  budget.allocateMemory = bytes => { allocate(bytes); if (bytes > 1000000) setTimeout(() => controller.abort(reason), 0); };
  await assert.rejects(collect(coverRect([frame(512, 512)], options, budget, read, controller.signal)), error => error === reason);
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});

it("releases reference storage on early return without pulling another input", async () => {
  const input = frame(), budget = new MediaBudgetTracker();
  function* frames() { yield input; assert.fail("unexpected next frame"); }
  const iterator = coverRect(frames(), options, budget, read);
  await iterator.next();
  await iterator.return(undefined);
  assert.equal(budget.getStats().currentMemoryBytes, input.data.length + input.native.pixels.length);
});

it("rejects invalid options, mismatched dimensions and non-JPEG references", async () => {
  for (const argument of ["mode=cover", "mode=invalid", "cover=/patch.jpg:mode=cover:unknown=1"]) {
    await assert.rejects(collect(coverRect([frame()], argument, new MediaBudgetTracker(), read)), /cover_rect:/);
  }
  const input = frame(); input.filterMetadata["lavfi.rect.w"] = "4";
  await assert.rejects(collect(coverRect([input], options, new MediaBudgetTracker(), read)), /dimensions/);
  const budget = new MediaBudgetTracker();
  await assert.rejects(collect(coverRect([frame()], options, budget, async () => Uint8Array.of(1, 2, 3))));
  assert.equal(budget.getStats().currentMemoryBytes, 0);
});
