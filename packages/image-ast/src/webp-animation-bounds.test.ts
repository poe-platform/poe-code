import { expect, it } from "vitest";
import nativeSharp from "sharp";
import type { RgbaImage } from "./ast.js";
import { encodeWebpImage, readWebpMetadata } from "./codecs/webp.js";
import { encodeWebpFromStorage } from "./codecs/webp-storage.js";

function movingPatch(width: number, height: number): RgbaImage {
  const data = new Uint8Array(width * height * 4 * 4);
  for (let frame = 0; frame < 4; frame++)
    for (let y = frame; y < frame + 2; y++) for (let x = frame; x < frame + 2; x++)
      data.set([70 + frame * 40, 90, 210, frame === 2 ? 128 : 255], ((frame * height + y) * width + x) * 4);
  return { width, height: height * 4, pageHeight: height, data, delay: [41, 116, 37, 90], loop: 5,
    channels: 4, depth: "uchar", space: "srgb", hasAlpha: true, density: 72 };
}

function rectangles(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const u24 = (at: number) => bytes[at]! | bytes[at + 1]! << 8 | bytes[at + 2]! << 16;
  const result: { x: number; y: number; width: number; height: number }[] = [];
  expect(view.getUint32(4, true) + 8).toBe(bytes.length);
  let at = 12;
  for (; at < bytes.length;) {
    const length = view.getUint32(at + 4, true);
    if (String.fromCharCode(...bytes.subarray(at, at + 4)) === "ANMF")
      result.push({ x: u24(at + 8) * 2, y: u24(at + 11) * 2, width: u24(at + 14) + 1, height: u24(at + 17) + 1 });
    at += 8 + length + (length & 1);
  }
  expect(at).toBe(bytes.length);
  return result;
}

async function retained(image: RgbaImage, options?: Parameters<typeof encodeWebpImage>[1]) {
  const chunks: Uint8Array[] = [];
  const borrowed = new Uint8Array(4096);
  for await (const chunk of encodeWebpFromStorage({ ...image, position: 19 }, {
    allocate() { throw new Error("no animation scratch allocation"); },
    async write() { throw new Error("no animation scratch writes"); },
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(4096);
      borrowed.set(image.data.subarray(position - 19, position - 19 + length));
      return borrowed.subarray(0, length);
    }
  }, new AbortController().signal, options)) chunks.push(chunk);
  return Buffer.concat(chunks);
}

it.each([false, true])("bounds animated WebP coded area independently of transparent margins (retained=%s)", async stored => {
  for (const [width, height] of [[8, 6], [16, 12], [32, 24]]) {
    const image = movingPatch(width!, height!);
    const encoded = stored ? await retained(image) : encodeWebpImage(image);
    const frames = rectangles(encoded);
    expect(frames).toHaveLength(4);
    expect(frames.reduce((area, frame) => area + frame.width * frame.height, 0)).toBeLessThanOrEqual(36);
    expect(frames.every(frame => frame.x % 2 === 0 && frame.y % 2 === 0)).toBe(true);
    expect(readWebpMetadata(encoded)).toMatchObject({ width, height, delay: image.delay, loop: 5 });
    expect(await nativeSharp(encoded, { animated: true }).ensureAlpha().raw().toBuffer()).toEqual(Buffer.from(image.data));
    if (stored) expect(encoded).toEqual(Buffer.from(encodeWebpImage(image)));
  }
});

it("clears disjoint and empty frames, preserving exact hidden RGB and near-lossless parity", async () => {
  const image = movingPatch(33, 25), frameLength = image.width * image.pageHeight! * 4;
  image.data.fill(0, frameLength, frameLength * 3);
  image.data.set([13, 27, 39, 0], ((3 * 25 + 23) * 33 + 31) * 4);
  for (const webpExact of [true, false]) for (const webpNearLossless of [100, 60]) {
    const options = { webpExact, webpNearLossless };
    const bytes = encodeWebpImage(image, options);
    expect(await retained(image, options)).toEqual(Buffer.from(bytes));
    const frames = rectangles(bytes);
    expect(frames[1]).toMatchObject({ width: 1, height: 1 });
    expect(frames[2]).toMatchObject({ width: 1, height: 1 });
    const expected = image.data.map((value, index) => !webpExact && index % 4 !== 3 && image.data[index - index % 4 + 3] === 0 ? 0 : value);
    expect(await nativeSharp(bytes, { animated: true }).ensureAlpha().raw().toBuffer()).toEqual(Buffer.from(expected));
  }
});

it.each([false, true])("propagates bounded scan work failures before emission (cancel=%s)", async cancel => {
  const image = movingPatch(128, 96), controller = new AbortController(), reason = new Error("scan budget");
  let reads = 0;
  const stream = encodeWebpFromStorage({ ...image, position: 0 }, {
    allocate() { throw new Error("unexpected allocation"); },
    async write() { throw new Error("unexpected write"); },
    async read(position, length) {
      if (++reads === 8) {
        if (cancel) controller.abort(reason);
        else throw reason;
      }
      return image.data.subarray(position, position + length);
    }
  }, controller.signal);
  await expect(stream.next()).rejects.toBe(reason);
  expect(reads).toBe(8);
});

it("crops near-lossless frames after preprocessing with the original canvas neighbors", async () => {
  const width = 80, height = 70, data = new Uint8Array(width * height * 4 * 2);
  for (let frame = 0; frame < 2; frame++)
    for (let y = 5; y < 25; y++) for (let x = 3; x < 23; x++)
      data.set([x * 11, y * 7, (x * 13 + y * 19 + frame * 31) % 256, 255], ((frame * height + y) * width + x) * 4);
  const image = { ...movingPatch(width, height), height: height * 2, data, delay: [41, 116] };
  const options = { webpNearLossless: 45, webpExact: false };
  const encoded = encodeWebpImage(image, options);
  expect(await retained(image, options)).toEqual(Buffer.from(encoded));
  expect(rectangles(encoded).every(frame => frame.width * frame.height < width * height / 2)).toBe(true);
  const frames: Buffer[] = [];
  for (let frame = 0; frame < 2; frame++) {
    const bytes = encodeWebpImage({ ...image, height, pageHeight: height,
      data: data.subarray(frame * width * height * 4, (frame + 1) * width * height * 4) }, options);
    frames.push(await nativeSharp(bytes).ensureAlpha().raw().toBuffer());
  }
  expect(await nativeSharp(encoded, { animated: true }).ensureAlpha().raw().toBuffer()).toEqual(Buffer.concat(frames));
});
