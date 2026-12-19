import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { rotateImage, affineImage } from "./transform.js";
import { transformStoredImage } from "./storage.js";

function fixture(channels: 1 | 2 | 3 | 4 = 3) {
  const color = channels < 3 ? [28114, 28114, 28114, 65535] : [28114, 44562, 61524, 65535];
  const data16 = Uint16Array.from({ length: 40 * 30 * 4 }, (_, index) => color[index % 4]!);
  const image: RgbaImage = { width: 40, height: 30, data16, data: Uint8Array.from(data16, value => Math.round(value / 257)),
    channels, hasAlpha: channels % 2 === 0, depth: "ushort", space: channels < 3 ? "grey16" : "rgb16", format: "png", density: 72 };
  const memory = new Uint8Array(200000), borrowed = new Uint8Array(4096);
  memory.set(image.data, 8); memory.set(new Uint8Array(data16.buffer), 8 + image.data.length);
  let end = 8 + image.data.length + data16.byteLength;
  const storage = {
    allocate: vi.fn((length: number) => { const position = end; end += length; if (end > memory.length) throw new Error("quota"); return position; }),
    read: vi.fn(async (position: number, length: number) => {
      if (position < 8 || length > 4096 || position + length > end) throw new Error("unallocated read");
      borrowed.set(memory.subarray(position, position + length)); return borrowed.subarray(0, length);
    }),
    write: vi.fn(async (position: number, bytes: Uint8Array) => {
      if (position < 8 || bytes.length > 4096 || position + bytes.length > end) throw new Error("unallocated write");
      memory.set(bytes, position);
    })
  };
  const { data, data16: ignored, ...metadata } = image;
  return { image, color, memory, storage, stored: { ...metadata, position: 8, storedData16: { position: 8 + data.length, length: data16.length } } };
}

for (const channels of [1, 2, 3, 4] as const) {
  it.each([30, 45, 135, 210, 315, 90])(`rotates a constant 16-bit field with ${channels} channels at %i degrees`, async angle => {
    const { image, color, memory, storage, stored } = fixture(channels);
    const background = { r: 0, g: 0, b: 0, a: 255 };
    const buffered = rotateImage(image, angle, background);
    const retained = await transformStoredImage(stored, storage, { kind: "rotate", angle, background }, new AbortController().signal);
    const samples = new Uint16Array(memory.buffer, retained.storedData16!.position, retained.storedData16!.length);
    for (const data of [buffered.data16!, samples]) {
      expect(data).toHaveLength(buffered.width * buffered.height * 4);
      expect(Array.from(data.slice(0, 4))).toEqual(angle === 90 ? color : [0, 0, 0, 65535]);
      const center = (Math.floor(buffered.height / 2) * buffered.width + Math.floor(buffered.width / 2)) * 4;
      expect(Array.from(data.slice(center, center + 4))).toEqual(color);
    }
    expect(samples).toEqual(buffered.data16);
    expect(memory.slice(retained.position, retained.position + buffered.data.length)).toEqual(buffered.data);
    expect(memory.slice(stored.storedData16.position, stored.storedData16.position + image.data16!.byteLength)).toEqual(new Uint8Array(image.data16!.buffer));
    if (angle !== 90) expect(storage.allocate.mock.calls.some(([length]) => length === buffered.width * buffered.height * 8)).toBe(true);
  });
}

it("interpolates full-depth colors using full-depth alpha", async () => {
  const { image, stored, storage, memory } = fixture(4);
  image.data16!.set([10001, 20001, 30001, 12345, 50003, 40003, 30003, 54321]);
  memory.set(new Uint8Array(image.data16!.buffer), stored.storedData16.position);
  const spec = { matrix: [1, 0, 0, 1] as const, idx: -0.5, background: { r: 0, g: 0, b: 0, a: 0 } };
  const result = affineImage(image, spec);
  const retained = await transformStoredImage(stored, storage, { kind: "affine", ...spec }, new AbortController().signal);
  expect(new Uint16Array(memory.buffer, retained.storedData16!.position, retained.storedData16!.length)).toEqual(result.data16);
  expect(Array.from(result.data16!.slice(0, 4))).toEqual([
    Math.round((10001 * 12345 + 50003 * 54321) / 66666),
    Math.round((20001 * 12345 + 40003 * 54321) / 66666),
    Math.round((30001 * 12345 + 30003 * 54321) / 66666), 33333
  ]);
});

it.each(["cancel", "quota", "short read"])("propagates high-depth affine %s failures", async mode => {
  const { stored, storage } = fixture(), controller = new AbortController(), reason = new Error(mode);
  if (mode === "quota") {
    const allocate = storage.allocate.getMockImplementation()!;
    storage.allocate.mockImplementation(length => { if (length === 49 * 49 * 8) throw reason; return allocate(length); });
  } else {
    const read = storage.read.getMockImplementation()!;
    storage.read.mockImplementationOnce(async (position, length) => {
      const bytes = await read(position, length);
      if (mode === "cancel") controller.abort(reason);
      return mode === "short read" ? bytes.subarray(1) : bytes;
    });
  }
  await expect(transformStoredImage(stored, storage, { kind: "rotate", angle: 45, background: { r: 0, g: 0, b: 0, a: 255 } }, controller.signal))
    .rejects.toThrow(mode === "short read" ? "Truncated image backing storage" : mode);
  expect(storage.write).not.toHaveBeenCalled();
});

it.each([{ r: 17, g: 83, b: 209, a: 255 }, { r: 0, g: 0, b: 0, a: 0 }])("fills high-depth corners with $a alpha", async background => {
  const { image, stored, storage, memory } = fixture();
  const result = rotateImage(image, 45, background);
  const retained = await transformStoredImage(stored, storage, { kind: "rotate", angle: 45, background }, new AbortController().signal);
  expect(Array.from(result.data16!.slice(0, 4))).toEqual([background.r, background.g, background.b, background.a].map(value => value * 257));
  expect(new Uint16Array(memory.buffer, retained.storedData16!.position, retained.storedData16!.length)).toEqual(result.data16);
  expect(result.hasAlpha).toBe(background.a < 255);
});
