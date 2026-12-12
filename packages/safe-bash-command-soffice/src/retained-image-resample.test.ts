import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { resamplePdfImage } from "./retained-image-resample.js";
import reference from "./fixtures/pdf-image-resampling.json" with {type: "json"};

const metadata = {format: "raw", space: "srgb", channels: 4, depth: "uchar", density: 72, hasAlpha: true} as const;

// Independent Python evaluation of the pinned LibreOffice convolution, including
// intermediate byte truncation, inverted transparency and smaller-intermediate
// pass order (vertical on ties). RGB uses ordinary color arithmetic.
for (const {width, height, targetWidth, targetHeight, samples} of reference.twoDimensional) {
  it(`filters independent RGBA planes ${width}x${height} → ${targetWidth}x${targetHeight}`, async () => {
    const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
    const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
    const data = Uint8Array.from({length: width * height * 4}, (_, i) => (Math.floor(i / 4) % width * 37 + Math.floor(i / (width * 4)) * 83 + i % 4 * 61) % 256);
    try {
      const position = await storage.append(data);
      const image = {...metadata, position, width, height};
      assert.equal(await resamplePdfImage(image, storage, {width, height}, signal), image);
      const result = await resamplePdfImage(image, storage, {width: targetWidth, height: targetHeight}, signal);
      assert.deepEqual([result.width, result.height], [targetWidth, targetHeight]);
      assert.deepEqual(Array.from(await storage.read(result.position, samples.length)), samples);
      assert.deepEqual(await storage.read(position, data.length), data);
    } finally {await storage.close(); await fs.destroy();}
  });
}

it("spills wide-image intermediates while bounding each backing transfer", async t => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal}, 1);
  const data = Uint8Array.from({length: 8193 * 3 * 4}, (_, i) => [17, 91, 203, 128][i % 4]!);
  try {
    const position = await storage.append(data), read = storage.read.bind(storage), write = storage.write.bind(storage);
    let reads = 0, writes = 0;
    t.mock.method(storage, "read", async (offset: number, length: number) => {assert.ok(length <= 4096); reads++; return read(offset, length);});
    t.mock.method(storage, "write", async (offset: number, bytes: Uint8Array) => {assert.ok(bytes.length <= 16384); writes++; return write(offset, bytes);});
    const result = await resamplePdfImage({...metadata, position, width: 8193, height: 3}, storage, {width: 4096, height: 1}, signal);
    assert.ok(reads > 1 && writes > 1);
    assert.deepEqual(await read(result.position, 4096 * 4), data.slice(0, 4096 * 4));
    for (let offset = 0; offset < data.length; offset += 4096) {
      const length = Math.min(4096, data.length - offset);
      assert.deepEqual(await read(position + offset, length), data.slice(offset, offset + length));
    }
  } finally {await storage.close(); await fs.destroy();}
});

for (const operation of ["allocate", "read", "write", "cancel"] as const) it(`propagates resampling ${operation} failure without changing source pixels`, async t => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: new AbortController().signal}, 1);
  const data = new Uint8Array(64 * 64 * 4).fill(127), failure = new Error(`resampling ${operation}`);
  try {
    const position = await storage.append(data), read = storage.read.bind(storage);
    if (operation === "cancel") t.mock.method(storage, "read", async (offset: number, length: number) => {
      const bytes = await read(offset, length); controller.abort(failure); return bytes;
    });
    else t.mock.method(storage, operation, () => {throw failure;});
    await assert.rejects(resamplePdfImage({...metadata, position, width: 64, height: 64}, storage, {width: 32, height: 32}, controller.signal), error => error === failure);
    assert.deepEqual(await read(position, data.length), data);
  } finally {await storage.close(); await fs.destroy();}
});

it("yields during a large sampling footprint so cancellation can interrupt convolution", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal: new AbortController().signal});
  const failure = new Error("cancel convolution");
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const position = await storage.append(new Uint8Array(10000 * 4));
    timer = setTimeout(() => controller.abort(failure), 0);
    await assert.rejects(resamplePdfImage({...metadata, position, width: 10000, height: 1}, storage, {width: 1, height: 1}, controller.signal), error => error === failure);
  } finally {clearTimeout(timer); await storage.close(); await fs.destroy();}
});
