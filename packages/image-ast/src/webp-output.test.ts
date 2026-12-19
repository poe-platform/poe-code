import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { buildExifApp1Segment } from "./codecs/exif.js";

import sharp from "./index.js";
import nativeSharp from "sharp";
import { onTestFinished, expect, it } from "vitest";
import { encodeWebpImage, readWebpMetadata } from "./codecs/webp.js";
import { encodeWebpFromStorage } from "./codecs/webp-storage.js";
import type { RgbaImage } from "./ast.js";

it("keeps 16-bit WebP backing reads within 4 KiB, including unaligned views", async () => {
  const data16 = Uint16Array.from({length: 1025 * 4}, (_, index) => index * 433 + 17);
  const samples = new Uint8Array(data16.buffer), backing = new Uint8Array(samples.length + 1);
  backing.set(samples, 1);
  const image: RgbaImage = {width: 1025, height: 1, channels: 4, space: "rgb16", depth: "ushort",
    density: 72, hasAlpha: true, format: "raw", data: new Uint8Array(data16.length), data16};
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeWebpFromStorage({...image, position: 0,
    storedData16: {position: 0, length: data16.length}}, {
      allocate() { throw new Error("unexpected allocation"); },
      async write() { throw new Error("unexpected write"); },
      async read(position, length) {
        expect(length).toBeLessThanOrEqual(4096);
        return backing.subarray(position + 1, position + length + 1);
      }
    }, new AbortController().signal)) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(encodeWebpImage(image)));
});

const vectors = [
  {
    width: 1,
    height: 1,
    alpha: false,
    density: 72,
    metadata: {
      format: "webp",
      width: 1,
      height: 1,
      space: "srgb",
      channels: 3,
      depth: "uchar",
      density: 72,
      hasAlpha: false,
    }
  },
  {
    width: 1,
    height: 1,
    alpha: false,
    density: 144,
    metadata: {
      format: "webp",
      width: 1,
      height: 1,
      space: "srgb",
      channels: 3,
      depth: "uchar",
      density: 144,
      hasAlpha: false,
      orientation: 6,
    }
  },
  {
    width: 1,
    height: 1,
    alpha: true,
    density: 72,
    metadata: {
      format: "webp",
      width: 1,
      height: 1,
      space: "srgb",
      channels: 4,
      depth: "uchar",
      density: 72,
      hasAlpha: true,
    }
  },
  {
    width: 1,
    height: 1,
    alpha: true,
    density: 144,
    metadata: {
      format: "webp",
      width: 1,
      height: 1,
      space: "srgb",
      channels: 4,
      depth: "uchar",
      density: 144,
      hasAlpha: true,
      orientation: 6,
    }
  },
  {
    width: 7,
    height: 3,
    alpha: false,
    density: 72,
    metadata: {
      format: "webp",
      width: 7,
      height: 3,
      space: "srgb",
      channels: 3,
      depth: "uchar",
      density: 72,
      hasAlpha: false,
    }
  },
  {
    width: 7,
    height: 3,
    alpha: false,
    density: 144,
    metadata: {
      format: "webp",
      width: 7,
      height: 3,
      space: "srgb",
      channels: 3,
      depth: "uchar",
      density: 144,
      hasAlpha: false,
      orientation: 6,
    }
  },
  {
    width: 7,
    height: 3,
    alpha: true,
    density: 72,
    metadata: {
      format: "webp",
      width: 7,
      height: 3,
      space: "srgb",
      channels: 4,
      depth: "uchar",
      density: 72,
      hasAlpha: true,
    }
  },
  {
    width: 7,
    height: 3,
    alpha: true,
    density: 144,
    metadata: {
      format: "webp",
      width: 7,
      height: 3,
      space: "srgb",
      channels: 4,
      depth: "uchar",
      density: 144,
      hasAlpha: true,
      orientation: 6,
    }
  },
  {
    width: 64,
    height: 17,
    alpha: false,
    density: 72,
    metadata: {
      format: "webp",
      width: 64,
      height: 17,
      space: "srgb",
      channels: 3,
      depth: "uchar",
      density: 72,
      hasAlpha: false,
    }
  },
  {
    width: 64,
    height: 17,
    alpha: false,
    density: 144,
    metadata: {
      format: "webp",
      width: 64,
      height: 17,
      space: "srgb",
      channels: 3,
      depth: "uchar",
      density: 144,
      hasAlpha: false,
      orientation: 6,
    }
  },
  {
    width: 64,
    height: 17,
    alpha: true,
    density: 72,
    metadata: {
      format: "webp",
      width: 64,
      height: 17,
      space: "srgb",
      channels: 4,
      depth: "uchar",
      density: 72,
      hasAlpha: true,
    }
  },
  {
    width: 64,
    height: 17,
    alpha: true,
    density: 144,
    metadata: {
      format: "webp",
      width: 64,
      height: 17,
      space: "srgb",
      channels: 4,
      depth: "uchar",
      density: 144,
      hasAlpha: true,
      orientation: 6,
    }
  },
  {
    width: 257,
    height: 129,
    alpha: false,
    density: 72,
    metadata: {
      format: "webp",
      width: 257,
      height: 129,
      space: "srgb",
      channels: 3,
      depth: "uchar",
      density: 72,
      hasAlpha: false,
    }
  },
  {
    width: 257,
    height: 129,
    alpha: false,
    density: 144,
    metadata: {
      format: "webp",
      width: 257,
      height: 129,
      space: "srgb",
      channels: 3,
      depth: "uchar",
      density: 144,
      hasAlpha: false,
      orientation: 6,
    }
  },
  {
    width: 257,
    height: 129,
    alpha: true,
    density: 72,
    metadata: {
      format: "webp",
      width: 257,
      height: 129,
      space: "srgb",
      channels: 4,
      depth: "uchar",
      density: 72,
      hasAlpha: true,
    }
  },
  {
    width: 257,
    height: 129,
    alpha: true,
    density: 144,
    metadata: {
      format: "webp",
      width: 257,
      height: 129,
      space: "srgb",
      channels: 4,
      depth: "uchar",
      density: 144,
      hasAlpha: true,
      orientation: 6,
    }
  }
];
function raster(v: (typeof vectors)[number]): RgbaImage {
  return {
    width: v.width,
    height: v.height,
    data: Uint8Array.from({ length: v.width * v.height * 4 }, (_, i) =>
      i % 4 === 3 ? (v.alpha ? (i * 7) % 256 : 255) : (i * 43 + Math.floor(i / 11)) % 256
    ),
    format: "raw",
    space: "srgb",
    channels: 4,
    depth: "uchar",
    density: v.density,
    orientation: v.density === 72 ? 1 : 6,
    hasAlpha: v.alpha
  };
}
it.each(vectors)("preserves lossless WebP pixels and metadata %j", async (v) => {
  const image = raster(v),
    signal = new AbortController().signal;
  let reads = 0;
  const storage = {
    allocate() {
      throw new Error("unexpected allocation");
    },
    async write() {
      throw new Error("unexpected write");
    },
    async read(position: number, length: number, options?: { signal?: AbortSignal }) {
      expect(options?.signal).toBe(signal);
      expect(length).toBeLessThanOrEqual(4096);
      reads++;
      return image.data.subarray(position - 19, position - 19 + length);
    }
  };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeWebpFromStorage({ ...image, position: 19 }, storage, signal)) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  const result = new Uint8Array(chunks.reduce((n, c) => n + c.length, 0));
  let at = 0;
  for (const c of chunks) {
    result.set(c, at);
    at += c.length;
  }
  expect(reads).toBeGreaterThan(0);
  expect(await nativeSharp(result).ensureAlpha().raw().toBuffer()).toEqual(Buffer.from(image.data));
  expect(readWebpMetadata(result)).toEqual({ ...v.metadata, size: result.length, ...(v.metadata.orientation === undefined ? {} : { resolution: { x: v.metadata.density, y: v.metadata.density, unit: "inch" }, exif: buildExifApp1Segment({ orientation: v.metadata.orientation, density: v.metadata.density }).subarray(6) }) });
  expect(encodeWebpImage(image)).toEqual(result);
});

it.each(["png", "ppm", "pgm", "pbm", "bmp", "tiff", "gif", "jpeg"] as const)(
  "streams WebP output from %s through caller storage",
  async (format) => {
    const fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const pixels = Uint8Array.from({ length: 37 * 29 * 4 }, (_, i) => (i * 43) % 256),
      bytes = sharp(pixels, { raw: { width: 37, height: 29, channels: 4 } })
        .toFormat(format)
        .toBufferSync();
    await writeFuseFile(fs, "/in", bytes);
    const guarded = new Proxy(fs, {
      get(target, key) {
        if (key === "readFile" || key === "writeFile")
          return () => {
            throw new Error("whole-file I/O forbidden");
          };
        const value = Reflect.get(target, key, target);
        return typeof value === "function" ? value.bind(target) : value;
      }
    });
    const pipeline = (image: ReturnType<typeof sharp>) =>
      image.resize(19, 13).flip().rotate(17).webp({ quality: 83 });
    const expected = pipeline(sharp(bytes)).toBufferWithObjectSync(),
      info = await pipeline(sharp("/in", { filesystem: guarded })).toFile("/out");
    const actual = await readFuseFile(fs, "/out");
    expect(info).toEqual({ ...expected.info, size: actual.length });
    expect(Buffer.compare(actual, expected.data)).toBe(0);
    expect((await readFuseDirectory(fs, "/")).map((entry) => new TextDecoder().decode(entry.name)).sort()).toEqual(["in", "out"]);
  }
);

it("honors backpressure, chunk ownership, cancellation and caller cleanup ownership", async () => {
  const image = raster(vectors.at(-1)!),
    controller = new AbortController(),
    borrowed = new Uint8Array(4096);
  let reads = 0;
  const storage = {
    allocate() {
      throw new Error("allocate");
    },
    async write() {
      throw new Error("write");
    },
    async read(position: number, length: number) {
      reads++;
      borrowed.fill(0);
      borrowed.set(image.data.subarray(position, position + length));
      return borrowed.subarray(0, length);
    },
    async close() {
      throw new Error("caller owns cleanup");
    }
  };
  const stream = encodeWebpFromStorage({ ...image, position: 0 }, storage, controller.signal);
  expect(reads).toBe(0);
  const first = await stream.next(),
    copy = new Uint8Array(first.value!);
  const sizingReads = reads;
  expect(sizingReads).toBeGreaterThan(1);
  await Promise.resolve();
  expect(reads).toBe(sizingReads);
  const second = await stream.next();
  expect(second.value!.length).toBeLessThanOrEqual(4096);
  expect(first.value).toEqual(copy);
  const reason = new Error("cancelled downstream");
  controller.abort(reason);
  await expect(stream.next()).rejects.toBe(reason);
  expect(reads).toBe(sizingReads + 1);
});
for (const short of [false, true])
  it(`preserves ${short ? "short read" : "backing failure"} diagnostics`, async () => {
    const image = raster(vectors[0]!),
      reason = new Error("read failure");
    const stream = encodeWebpFromStorage(
      { ...image, position: 0 },
      {
        allocate() {
          throw 0;
        },
        async write() {
          throw 0;
        },
        async read() {
          if (short) return new Uint8Array();
          throw reason;
        }
      },
      new AbortController().signal
    );
    if (short) await expect(stream.next()).rejects.toThrow("Truncated image backing storage");
    else await expect(stream.next()).rejects.toBe(reason);
  });

it.each([{ width: 16385, height: 1 }, { width: 1, height: 16385 }])(
  "rejects buffered WebP dimensions that exceed the 14-bit header: %j",
  async ({ width, height }) => {
    const image = sharp({ create: { width, height, channels: 4, background: "red" } }).webp();
    expect(() => image.toBufferSync()).toThrow(RangeError);
    await expect(image.toBuffer()).rejects.toThrow(RangeError);
  }
);

it.each([{ width: 16385, height: 1 }, { width: 1, height: 16385 }])(
  "rejects oversized stored WebP dimensions before reading pixels: %j",
  async ({ width, height }) => {
    const image = raster({ ...vectors[0]!, width, height });
    let reads = 0;
    const stream = encodeWebpFromStorage(
      { ...image, position: 0 },
      {
        allocate() { throw new Error("unexpected allocation"); },
        async write() { throw new Error("unexpected write"); },
        async read(position: number, length: number) {
          reads++;
          return image.data.subarray(position, position + length);
        }
      },
      new AbortController().signal
    );
    await expect(stream.next()).rejects.toThrow(RangeError);
    expect(reads).toBe(0);
  }
);

it.each([{ width: 16384, height: 1 }, { width: 1, height: 16384 }])(
  "preserves the maximum representable WebP dimensions: %j",
  async ({ width, height }) => {
    const image = raster({ ...vectors[0]!, width, height });
    const encoded = encodeWebpImage(image);
    expect(readWebpMetadata(encoded)).toMatchObject({ width, height });
    const chunks: Uint8Array[] = [];
    for await (const chunk of encodeWebpFromStorage(
      { ...image, position: 0 },
      {
        allocate() { throw new Error("unexpected allocation"); },
        async write() { throw new Error("unexpected write"); },
        async read(position: number, length: number) {
          return image.data.subarray(position, position + length);
        }
      },
      new AbortController().signal
    )) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(encoded));
  }
);

it("streams animated WebP with the same pixels, delays and loop as buffered output", async () => {
  const image = { ...raster(vectors[7]!), pages: 3, pageHeight: 1, delay: [70, 190, 0], loop: 3 };
  const expected = encodeWebpImage(image);
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeWebpFromStorage(
    { ...image, position: 19, delay: [], storedDelay: { length: 3, async at(index) { return image.delay[index]!; } } },
    {
      allocate() { throw new Error("unexpected allocation"); },
      async write() { throw new Error("unexpected write"); },
      async read(position, length) {
        expect(length).toBeLessThanOrEqual(4096);
        return image.data.subarray(position - 19, position - 19 + length);
      }
    },
    new AbortController().signal
  )) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(expected));
  expect(readWebpMetadata(expected)).toMatchObject({ width: 7, height: 1, pages: 3, delay: [70, 190, 0], loop: 3, density: 144, orientation: 6, hasAlpha: true });
  expect(readWebpMetadata(encodeWebpImage(image, { delay: [10, 20, 30], loop: 5 })))
    .toMatchObject({ pages: 3, delay: [10, 20, 30], loop: 5 });
});
