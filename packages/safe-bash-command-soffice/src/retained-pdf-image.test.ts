import assert from "node:assert/strict";
import { it } from "node:test";
import { inflateSync } from "node:zlib";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { PagedStorage } from "@poe-code/safe-fs/storage";
import { encodePng } from "@poe-code/pdf-ast";
import { retainPdfImage } from "./retained-pdf-image.js";

for (const mode of ['read', 'write', 'allocate', 'cancel'] as const) it(`preserves image backing ${mode} failures`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), storage = new PagedStorage({fs,cwd:'/',env:{},signal:controller.signal});
  const png = encodePng({width:1,height:1,data:Uint8Array.of(255,0,0,255)}), position = storage.allocate(png.length);
  await storage.write(position,png);
  const failure = new Error('backing failure'); let reads = 0;
  const backing = new Proxy(storage,{get(target,key){
    if (key === 'read') return async (offset: number, length: number) => {
      if (++reads === 3) { if (mode === 'cancel') controller.abort(failure); else if (mode === 'read') throw failure; }
      return target.read(offset,length);
    };
    if (key === 'allocate' && mode === 'allocate') return () => {throw failure;};
    if (key === 'write' && mode === 'write') return async () => {throw failure;};
    const value = Reflect.get(target,key,target); return typeof value === 'function' ? value.bind(target) : value;
  }});
  try { await assert.rejects(retainPdfImage(backing,{position,size:png.length,width:24,height:24},controller.signal),error=>error===failure); }
  finally {await storage.close();}
});

for (const width of [8, 32]) for (const lossless of [true, false]) for (const alpha of [255, 128]) for (const mode of ['write', 'cancel'] as const) {
  it(`propagates ${mode} during ${lossless ? 'lossless' : 'JPEG'} encoding (width=${width}, alpha=${alpha})`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    const storage = new PagedStorage({fs, cwd: '/', env: {}, signal: controller.signal});
    const png = encodePng({width, height: 32, data: Uint8Array.from({length: width * 32 * 4}, (_, i) => i % 4 === 3 ? alpha : 255)});
    const position = await storage.append(png), failure = new Error('encoding interrupted');
    const backing = new Proxy(storage, {get(target, key) {
      if (key === 'append') return async (bytes: Uint8Array) => {
        assert.ok(bytes.length <= 16384, 'bounded encoded chunks');
        if (mode === 'cancel') {controller.abort(failure); return target.append(bytes);}
        throw failure;
      };
      if (key === 'read') return (offset: number, length: number) => {
        assert.ok(length <= 16384, 'image decoding and encoding use bounded reads');
        return target.read(offset, length);
      };
      const value = Reflect.get(target, key, target);
      return typeof value === 'function' ? value.bind(target) : value;
    }});
    try {
      await assert.rejects(retainPdfImage(backing, {position, size: png.length, width: 144, height: 72}, controller.signal, lossless), error => error === failure);
      if (mode === "write") assert.deepEqual(await storage.read(position, png.length), png);
    } finally {await storage.close();}
  });
}

// Device rounding maps 7.2x3.6pt to 7.5x3.75pt, and the cropped 28.8pt width to 28.5pt.
for (const [width, height, resolution, crop, expected] of [
  [14.4, 7.2, 150, undefined, [30, 15]],
  [7.2, 3.6, 150, undefined, [16, 8]],
  [144, 72, 150, undefined, [120, 60]],
  [14.4, 7.2, 0, undefined, [120, 60]],
  [14.4, 14.4, 150, [50000, 0, 0, 0], [59, 30]],
  [7.2, 7.2, 150, [50000, 0, 0, 0], [30, 15]]
] as const) it(`caps image samples from the placed ${width}x${height}pt size at ${resolution} DPI (crop=${crop})`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const png = encodePng({width: 120, height: 60, data: Uint8Array.from({length: 120 * 60 * 4}, (_, i) => i % 4 === 0 ? 255 : i % 4 === 3 ? 128 : 0)});
  const position = storage.allocate(png.length);
  await storage.write(position, png);
  try {
    const result = await retainPdfImage(storage, {position, size: png.length, width, height, ...(crop ? {crop: [...crop]} : {})}, signal, true, 90, resolution);
    assert.ok(result);
    assert.deepEqual([result.width, result.height], expected);
    assert.ok(result.alpha, "retain the resized soft mask");
    assert.deepEqual(await storage.read(result.alpha, result.width * result.height), new Uint8Array(result.width * result.height).fill(128));
    const colors = inflateSync(await storage.read(result.position, result.size));
    for (let i = 0; i < colors.length; i += 3) {
      assert.ok(colors[i]! >= 254, "preserve unpremultiplied red");
      assert.equal(colors[i + 1], 0); assert.equal(colors[i + 2], 0);
    }
    assert.deepEqual(await storage.read(position, png.length), png);
  } finally {await storage.close(); await fs.destroy();}
});

for (const mode of ["read", "write", "allocate", "cancel"] as const) it(`propagates ${mode} failure during image resizing`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), signal = controller.signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const png = encodePng({width: 120, height: 60, data: new Uint8Array(120 * 60 * 4).fill(255)});
  const position = storage.allocate(png.length);
  await storage.write(position, png);
  const failure = new Error("resize backing failure");
  let resizing = false, failed = false;
  const backing = new Proxy(storage, {get(target, key) {
    if (key === "allocate") return (length: number) => {
      // The first reduced raster is 120x15 RGBA (vertical pass).
      if (length === 120 * 15 * 4) resizing = true;
      if (resizing && mode === "allocate") {failed = true; throw failure;}
      return target.allocate(length);
    };
    if (key === "read") return async (offset: number, length: number) => {
      assert.ok(length <= 16384, "bounded reads");
      if (resizing && (mode === "read" || mode === "cancel")) {
        failed = true;
        if (mode === "cancel") controller.abort(failure); else throw failure;
      }
      return target.read(offset, length);
    };
    if (key === "write") return async (offset: number, bytes: Uint8Array) => {
      assert.ok(bytes.length <= 16384, "bounded writes");
      if (resizing && mode === "write") {failed = true; throw failure;}
      return target.write(offset, bytes);
    };
    const value = Reflect.get(target, key, target); return typeof value === "function" ? value.bind(target) : value;
  }});
  try {
    await assert.rejects(retainPdfImage(backing, {position, size: png.length, width: 14.4, height: 7.2}, signal, true, 90, 150), error => error === failure);
    assert.ok(failed, "the failure must occur during resizing");
  } finally {await storage.close(); await fs.destroy();}
});

for (const resolution of [0, 150, 600]) it(`retains or reduces JPEG samples at ${resolution} DPI`, async () => {
  const {encodeJpegImage, decodePngImage} = await import("@poe-code/image-ast");
  const png = encodePng({width: 120, height: 60, data: new Uint8Array(120 * 60 * 4).fill(255)});
  const jpeg = encodeJpegImage(decodePngImage(png));
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const position = storage.allocate(jpeg.length);
  await storage.write(position, jpeg);
  try {
    const image = await retainPdfImage(storage, {position, size: jpeg.length, width: 14.4, height: 7.2}, signal, true, 90, resolution);
    assert.ok(image);
    assert.deepEqual([image.width, image.height], resolution === 150 ? [30, 15] : [120, 60]);
    assert.equal(image.jpeg, resolution !== 150);
    assert.equal(image.alpha, 0);
    if (resolution === 150) {
      const rgb = inflateSync(await storage.read(image.position, image.size));
      assert.ok(rgb.every(value => value >= 254), "preserve white JPEG samples");
    }
    assert.deepEqual(await storage.read(position, jpeg.length), jpeg);
  } finally {await storage.close(); await fs.destroy();}
});

for (const [width, height] of [[31, 96], [32, 96], [96, 31], [96, 32]] as const)
it(`selects compression after resizing to ${width}x${height}`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const png = encodePng({width: width * 2, height: height * 2,
    data: Uint8Array.from({length: width * height * 16}, (_, i) => i % 4 === 3 ? 128 : i % 4 === 0 ? 255 : 0)});
  const position = await storage.append(png);
  try {
    const image = await retainPdfImage(storage, {position, size: png.length, width: width * 0.75, height: height * 0.75}, signal, false, 90, 96);
    assert.ok(image);
    assert.deepEqual([image.width, image.height], [width, height]);
    assert.equal(image.jpeg, width >= 32 && height >= 32);
    assert.ok(image.alpha);
    assert.deepEqual(await storage.read(image.alpha, width * height), new Uint8Array(width * height).fill(128));
    if (!image.jpeg) {
      const rgb = inflateSync(await storage.read(image.position, image.size));
      assert.deepEqual(new Uint8Array(rgb), Uint8Array.from({length: width * height * 3}, (_, i) => i % 3 === 0 ? 255 : 0));
    }
    assert.deepEqual(await storage.read(position, png.length), png);
  } finally {await storage.close(); await fs.destroy();}
});

for (const [width, height] of [[50, 100], [100, 50]] as const) it(`retains the original ${width}x${height} JPEG at 100 DPI`, async () => {
  const {encodeJpegImage, decodePngImage} = await import("@poe-code/image-ast");
  const jpeg = encodeJpegImage(decodePngImage(encodePng({width, height, data: new Uint8Array(width * height * 4).fill(255)})));
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal, storage = new PagedStorage({fs, cwd: "/", env: {}, signal});
  const position = await storage.append(jpeg);
  try {
    const image = await retainPdfImage(storage, {position, size: jpeg.length, width: width * 0.36, height: height * 0.36}, signal, true, 90, 100);
    assert.ok(image);
    assert.deepEqual([image.width, image.height], [width, height]);
    assert.equal(image.jpeg, true);
    assert.equal(image.position, position, "reuse original JPEG payload");
    assert.deepEqual(await storage.read(image.position, image.size), jpeg);
  } finally {await storage.close(); await fs.destroy();}
});
