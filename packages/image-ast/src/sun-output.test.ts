import { expect, it, vi } from "vitest";
import type { RgbaImage } from "./ast.js";
import { encodeSunFromStorage, encodeSunImage } from "./codecs/sun-output.js";
import fixture from "../../../tests/fixtures/media/sun-alpha-output.json" with { type: "json" };
import { decodeImage, encodeImage } from "./codecs/index.js";
import { encodeStoredImage } from "./image-encode.js";

function image(width: number): RgbaImage {
  const height = 3;
  return { width, height, data: Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 || Math.floor(i / 4) % 3 === 0 ? 255 : 0),
    format: "raw", space: "b-w", channels: 1, depth: "uchar", density: 72, hasAlpha: false };
}

it.each([1, 7, 8, 9, 16, 17, 1025, 32769])("packs width %i with bounded reads and borrowed storage", async width => {
  const raster = image(width), scratch = new Uint8Array(4096);
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async (position: number, length: number) => {
    expect(length).toBeLessThanOrEqual(4096);
    scratch.fill(0); scratch.set(raster.data.subarray(position - 13, position - 13 + length));
    return scratch.subarray(0, length);
  }) };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeSunFromStorage({ ...raster, position: 13 }, storage, new AbortController().signal)) {
    expect(chunk.length).toBeLessThanOrEqual(4096);
    chunks.push(chunk);
  }
  const bytes = Buffer.concat(chunks), stride = Math.ceil(width / 16) * 2;
  expect(bytes.readUInt32BE(12)).toBe(1);
  expect(bytes.readUInt32BE(16)).toBe(stride * raster.height);
  expect(bytes.readUInt32BE(20)).toBe(1);
  expect(bytes.readUInt32BE(24)).toBe(0);
  expect(bytes.readUInt32BE(28)).toBe(0);
  expect(bytes.length).toBe(32 + stride * raster.height);
  expect(bytes).toEqual(Buffer.from(encodeSunImage(raster)));
  const readback = new Uint8Array(raster.data.length);
  for (let y = 0; y < raster.height; y++) for (let x = 0; x < width; x++) {
    const bit = (bytes[32 + y * stride + Math.floor(x / 8)]! >> (7 - x % 8)) & 1;
    readback.set([bit ? 0 : 255, bit ? 0 : 255, bit ? 0 : 255, 255], (y * width + x) * 4);
  }
  expect(readback).toEqual(raster.data);
  for (let y = 0; y < raster.height; y++) for (let x = width; x < stride * 8; x++)
    expect((bytes[32 + y * stride + Math.floor(x / 8)]! >> (7 - x % 8)) & 1).toBe(0);
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(storage.write).not.toHaveBeenCalled();
});

it.each([[true, false], [false, false], [true, true], [false, true]])("reports the encoded channel count (monochrome=%s, alpha=%s)", async (monochrome, hasAlpha) => {
  const raster = { ...image(7), hasAlpha };
  if (!monochrome) raster.data.set([255, 0, 0, 255]);
  const expected = { channels: hasAlpha ? 4 : monochrome ? 1 : 3, format: "sun" };
  expect(encodeImage(raster, { format: "sun" })).toMatchObject(expected);
  const storage = { allocate: () => 0, write: async () => {}, read: async (position: number, length: number) => raster.data.subarray(position, position + length) };
  const encoder = encodeStoredImage({ ...raster, position: 0 }, storage, new AbortController().signal, { format: "sun" });
  let result = await encoder.next();
  while (!result.done) result = await encoder.next();
  expect(result.value).toMatchObject(expected);
});

it.each([0, 128])("keeps RGB when a later chunk has non-bilevel samples (%i)", value => {
  const raster = image(1025);
  raster.data.set([value, 128, 128, 255], 4096);
  const bytes = Buffer.from(encodeSunImage(raster));
  expect(bytes.readUInt32BE(12)).toBe(24);
  expect(bytes.readUInt32BE(20)).toBe(3);
  expect([...bytes.subarray(32 + 1024 * 3, 32 + 1025 * 3)]).toEqual([value, 128, 128]);
});

it.each([["scan", false], ["pixels", false], ["pixels", true]] as const)("honors cancellation and short reads during %s (alpha=%s)", async (phase, hasAlpha) => {
  const raster = { ...image(7), hasAlpha };
  for (const cancel of [false, true]) {
    const controller = new AbortController(), reason = new Error("caller cancelled Sun output");
    let reads = 0;
    const storage = { allocate: () => 0, write: async () => {}, read: async () => {
      if (++reads === (phase === "scan" || hasAlpha ? 1 : 2)) {
        if (cancel) controller.abort(reason);
        else return raster.data.subarray(1);
      }
      return raster.data;
    } };
    const collect = async () => { for await (const chunk of encodeSunFromStorage({ ...raster, position: 0 }, storage, controller.signal)) void chunk; };
    await expect(collect()).rejects.toThrow(cancel ? reason : "Truncated Sun raster pixel storage");
  }
});

it("matches the recorded ImageMagick alpha Sun raster", async () => {
  const raster = decodeImage(Buffer.from(fixture.case.files["/in.pam"], "hex"));
  expect(Buffer.from(encodeSunImage(raster)).toString("hex")).toBe(fixture.native[1]);
  const storage = { allocate: () => 0, write: async () => {}, read: async (position: number, length: number) => raster.data.subarray(position, position + length) };
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeSunFromStorage({ ...raster, position: 0 }, storage, new AbortController().signal)) chunks.push(chunk);
  expect(Buffer.concat(chunks).toString("hex")).toBe(fixture.native[1]);
});
