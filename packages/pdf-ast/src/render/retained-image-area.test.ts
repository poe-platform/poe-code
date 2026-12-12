import {expect, test} from "vitest";
import {prepareRetainedImageSampler} from "./retained-image-sampling.js";
import {sampleSplashAreaSteps, type SplashImageArea} from "./image-sampling.js";

function image(width: number, height: number, read: (position: number, length: number) => Promise<Uint8Array>, palette?: readonly [number, number]) {
  return {name: "test", width, height, bitsPerComponent: 8, colorSpace: "DeviceRGB", matrix: [1, 0, 0, 1, 0, 0] as const,
    storedRgba: {position: 0, ...(palette ? {palette} : {}), storage: {read,
      allocate() { throw Error("unexpected reduction allocation"); },
      async write() { throw Error("unexpected reduction write"); }
    }}};
}

test("reads a 4096 by 16 area strip once while producing 256 averaged pixels", async () => {
  const width = 4096, height = 16, borrowed = new Uint8Array(4096);
  let reads = 0, bytes = 0;
  const sampler = await prepareRetainedImageSampler(image(width, height, async (position, length) => {
    expect(length).toBeLessThanOrEqual(4096);
    reads++; bytes += length;
    // Horizontal color bands with independent alpha: averages are known exactly.
    for (let at = 0; at < length; at += 4) {
      const y = Math.floor((position + at) / (width * 4));
      borrowed.set([y * 16, 240 - y * 16, 64, y * 8], at);
    }
    return borrowed.subarray(0, length);
  }), 1, 1);
  const out = new Float64Array(4);
  for (let x = 0; x < width; x += 16) {
    await sampler.sample(0, 0, [x, 0, x + 16, height], out);
    expect(Array.from(out)).toEqual([120, 120, 64, 60]);
  }
  expect({reads, bytes}).toEqual({reads: 64, bytes: width * height * 4});
});

test.each([false, true])("preserves area averages across range boundaries and changed row bands (packed: %s)", async packed => {
  const width = 2053, height = 19, palette = packed ? [0x125781ff, 0xfedcba80] as const : undefined;
  const data = Uint8Array.from({length: palette ? Math.ceil(width * height / 8) : width * height * 4}, (_, i) => i * 37 % 251);
  const decoded = palette ? Uint8Array.from({length: width * height * 4}, (_, i) => {
    const pixel = Math.floor(i / 4), color = palette[(data[Math.floor(pixel / 8)]! >>> (7 - pixel % 8)) & 1]!;
    return color >>> (24 - i % 4 * 8) & 255;
  }) : data;
  const borrowed = new Uint8Array(4096);
  const sampler = await prepareRetainedImageSampler(image(width, height, async (position, length) => {
    expect(length).toBeLessThanOrEqual(borrowed.length);
    borrowed.fill(0); borrowed.set(data.subarray(position, position + length));
    return borrowed.subarray(0, length);
  }, palette), 1, 1);
  const areas: SplashImageArea[] = [[0, 0, width, height], [1019, 2, 1041, 17], [1024, 2, 1040, 17],
    [2040, 2, width, 17], [2040, 3, width, 18], [0, 3, 17, 18], [0, 0, 1, 1]];
  for (const area of areas) {
    const expected = new Float64Array(4), actual = new Float64Array(4);
    for (const ignored of sampleSplashAreaSteps({width, height, data: decoded}, area, expected)) { /* drive reference */ }
    await sampler.sample(0, 0, area, actual);
    expect(actual).toEqual(expected);
  }
});

test("cancels even when the requested area is cached", async () => {
  const controller = new AbortController(), failure = new Error("cancel area");
  const sampler = await prepareRetainedImageSampler(image(4096, 16, async (_position, length) => new Uint8Array(length).fill(255)), 1, 1, controller.signal);
  await sampler.sample(0, 0, [0, 0, 16, 16], new Float64Array(4));
  controller.abort(failure);
  await expect(sampler.sample(0, 0, [16, 0, 32, 16], new Float64Array(4))).rejects.toBe(failure);
});

test("rejects truncated area ranges", async () => {
  const sampler = await prepareRetainedImageSampler(image(4096, 16, async (_position, length) => new Uint8Array(length - 1)), 1, 1);
  await expect(sampler.sample(0, 0, [0, 0, 16, 16], new Float64Array(4))).rejects.toThrow("Truncated retained PDF pixels");
});

test("preserves a failed range read and rebuilds its partial sums before retrying", async () => {
  const failure = new Error("storage quota"), borrowed = new Uint8Array(4096).fill(255);
  let fail = true;
  const sampler = await prepareRetainedImageSampler(image(4096, 16, async (position, length) => {
    if (position >= 4096 * 4 && fail) { fail = false; throw failure; }
    return borrowed.subarray(0, length);
  }), 1, 1);
  const out = new Float64Array(4);
  await expect(sampler.sample(0, 0, [0, 0, 16, 16], out)).rejects.toBe(failure);
  await sampler.sample(0, 0, [0, 0, 16, 16], out);
  expect(Array.from(out)).toEqual([255, 255, 255, 255]);
});

test("observes cancellation while building an area strip", async () => {
  const controller = new AbortController(), failure = new Error("cancel read");
  let reads = 0;
  const sampler = await prepareRetainedImageSampler(image(4096, 16, async (_position, length) => {
    if (++reads === 2) controller.abort(failure);
    return new Uint8Array(length).fill(255);
  }), 1, 1, controller.signal);
  await expect(sampler.sample(0, 0, [0, 0, 16, 16], new Float64Array(4))).rejects.toBe(failure);
  expect(reads).toBe(2);
});
