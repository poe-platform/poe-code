import {expect, test, vi} from "vitest";
import {sampleImageLinear} from "./image-sampling.js";
import {prepareRetainedImageSampler} from "./retained-image-sampling.js";
import {renderDisplayListToBitmap, renderOperationStreamWindow} from "./raster.js";

function fixture(width = 257, height = 129) {
  const data = Uint8Array.from({length: width * height * 4}, (_, i) => i % 4 === 3 ? 255 : i * 31 % 256);
  const borrowed = new Uint8Array(4096);
  const storage = {
    allocate() { throw Error("unexpected allocation"); },
    async write() { throw Error("unexpected write"); },
    read: vi.fn(async (position: number, length: number) => {
      expect(length).toBeLessThanOrEqual(4096);
      borrowed.set(data.subarray(position, position + length));
      return borrowed.subarray(0, length);
    })
  };
  const image = {name: "test", width, height, bitsPerComponent: 8, colorSpace: "DeviceRGB", matrix: [width, 0, 0, height, 0, 0] as const, storedRgba: {storage, position: 0}};
  return {data, storage, image};
}

test.each([false, true, "splash"] as const)("cached %s sampling completes synchronously", async smooth => {
  const {image, storage} = fixture();
  const sampler = await prepareRetainedImageSampler(image, 1, 1);
  const out = new Float64Array(4);
  const u = smooth === "splash" ? 20.25 : .1, v = smooth === "splash" ? 10.5 : .9;
  await sampler.sample(u, v, smooth, out);
  const expected = out.slice(), reads = storage.read.mock.calls.length;
  out.fill(0);
  expect(sampler.sample(u, v, smooth, out)).toBeUndefined();
  expect(out).toEqual(expected);
  expect(storage.read).toHaveBeenCalledTimes(reads);
});

test.each([false, true])("full-resolution raster batches timers with a frozen clock; cancellation=%s", async cancel => {
  const {image, data, storage} = fixture();
  const list = {pageIndex: 0, width: image.width, height: image.height, rotation: 0 as const, glyphs: [], paths: [], images: [{...image, storedRgba: undefined, decodedRgba: data}], annotations: []};
  let closed = false;
  const operations = async function* () { try { yield {kind: "image" as const, value: image}; } finally { closed = true; } };
  const controller = new AbortController(), reason = Error("cancel raster");
  const clock = vi.spyOn(performance, "now").mockReturnValue(100);
  const abortTimer = cancel ? setTimeout(() => controller.abort(reason), 0) : undefined;
  const timers = vi.spyOn(globalThis, "setTimeout");
  try {
    const result = renderOperationStreamWindow(list, operations, {x: 0, y: 0, width: image.width, height: image.height}, {scale: 1, signal: controller.signal});
    if (cancel) await expect(result).rejects.toBe(reason);
    else {
      expect(await result).toEqual(renderDisplayListToBitmap(list, {scale: 1}));
      expect(timers.mock.calls.length).toBeGreaterThan(0);
      expect(timers.mock.calls.length).toBeLessThanOrEqual(3);
    }
    expect(closed).toBe(true);
    expect(storage.read.mock.calls.length).toBeLessThan(200);
  } finally { clearTimeout(abortTimer); timers.mockRestore(); clock.mockRestore(); }
});


test("linear sampling crosses four borrowed pages without growing the cache", async () => {
  const {image, data, storage} = fixture(4096, 3);
  const sampler = await prepareRetainedImageSampler(image, 1, 1);
  const out = new Float64Array(4), expected = new Float64Array(4);
  const u = 1024 / image.width, v = 1 - 1 / image.height;
  await sampler.sample(u, v, true, out);
  sampleImageLinear({width: image.width, height: image.height, data}, u * image.width - .5, (1 - v) * image.height - .5, expected);
  expect(out).toEqual(expected);
  expect(storage.read).toHaveBeenCalledTimes(4);
  expect(sampler.sample(u, v, true, out)).toBeUndefined();
  // A fifth distinct page evicts an old page instead of retaining more memory.
  await sampler.sample(0, 0, false, out);
  await sampler.sample(u, v, true, out);
  expect(out).toEqual(expected);
  expect(storage.read.mock.calls.length).toBeGreaterThan(5);
});
