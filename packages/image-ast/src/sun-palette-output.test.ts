import { expect, it, vi } from "vitest";
import type { RgbaImage } from "./ast.js";
import { encodeSunFromStorage, encodeSunImage } from "./codecs/sun-output.js";

function raster(width: number, colors = 4): RgbaImage {
  const data = new Uint8Array(width * 3 * 4);
  for (let i = 0; i < width * 3; i++) {
    const color = i % colors;
    data.set([color & 255, color >> 8, 127, 255], i * 4);
  }
  return { width, height: 3, data, format: "raw", space: "srgb", channels: 3,
    depth: "uchar", density: 72, hasAlpha: false, isPalette: true };
}

it.each([1, 7, 8, 1023, 1024, 1025, 32769])("writes indexed rows with bounded borrowed reads at width %i", async width => {
  const image = raster(width), scratch = new Uint8Array(4096);
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: async (position: number, length: number) => {
    expect(length).toBeLessThanOrEqual(scratch.length);
    scratch.fill(0); scratch.set(image.data.subarray(position - 13, position - 13 + length));
    return scratch.subarray(0, length);
  } };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeSunFromStorage({ ...image, position: 13 }, storage, new AbortController().signal)) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks), stride = width + width % 2, colors = Math.min(4, width * image.height);
  expect(Array.from({ length: 8 }, (_, i) => bytes.readUInt32BE(i * 4))).toEqual(
    [0x59a66a95, width, image.height, 8, stride * image.height, 1, 1, colors * 3]);
  expect(bytes).toEqual(Buffer.from(encodeSunImage(image)));
  expect(bytes.length).toBe(32 + colors * 3 + stride * image.height);
  const readback = new Uint8Array(image.data.length);
  for (let y = 0; y < image.height; y++) {
    for (let x = 0; x < width; x++) {
      const index = bytes[32 + colors * 3 + y * stride + x]!;
      readback.set([bytes[32 + index]!, bytes[32 + colors + index]!, bytes[32 + colors * 2 + index]!, 255], (y * width + x) * 4);
    }
    if (width % 2) expect(bytes[32 + colors * 3 + y * stride + width]).toBe(0);
  }
  expect(readback).toEqual(image.data);
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(storage.write).not.toHaveBeenCalled();
});

it.each([256, 257])("bounds the palette at 256 entries (%i colors)", colors => {
  const image = raster(1025, colors), bytes = Buffer.from(encodeSunImage(image));
  expect(bytes.readUInt32BE(12)).toBe(colors === 256 ? 8 : 24);
  expect(bytes.readUInt32BE(20)).toBe(colors === 256 ? 1 : 3);
  expect(bytes.readUInt32BE(28)).toBe(colors === 256 ? 768 : 0);
  if (colors === 257) expect([...bytes.subarray(32 + 256 * 3, 32 + 257 * 3)]).toEqual([0, 1, 127]);
});

it.each(["scan", "pixels"])("checks cancellation and truncated reads during palette %s", async phase => {
  const image = raster(1025);
  for (const cancel of [false, true]) {
    const controller = new AbortController(), reason = new Error("caller cancelled palette output");
    let reads = 0;
    const storage = { allocate: () => 0, write: async () => {}, read: async (position: number, length: number) => {
      const data = image.data.subarray(position, position + length);
      if (++reads === (phase === "scan" ? 2 : 5)) {
        if (cancel) controller.abort(reason);
        else return data.subarray(1);
      }
      return data;
    } };
    const collect = async () => { for await (const chunk of encodeSunFromStorage({ ...image, position: 0 }, storage, controller.signal)) void chunk; };
    await expect(collect()).rejects.toThrow(cancel ? reason : "Truncated Sun raster pixel storage");
  }
});
