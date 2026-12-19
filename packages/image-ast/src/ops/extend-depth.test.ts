import { expect, it, vi } from "vitest";
import type { RgbaImage } from "../ast.js";
import { extendImage } from "./transform.js";
import { transformStoredImage } from "./storage.js";

for (const pages of [1, 2]) {
  it.each(["background", "copy", "repeat", "mirror"] as const)(`extends 16-bit samples across borrowed chunks and ${pages} pages: %s`, async extendWith => {
    const width = 521, pageHeight = 3, height = pageHeight * pages;
    const data16 = Uint16Array.from({ length: width * height * 4 }, (_, index) => (index * 7919 + 337) % 65536);
    const data = Uint8Array.from(data16, value => Math.round(value / 257));
    const image: RgbaImage = { width, height, pages, pageHeight, data, data16, format: "png", space: "srgb", channels: 4, depth: "ushort", density: 72, hasAlpha: true };
    const operation = { kind: "extend" as const, left: 3, right: 4, top: 1, bottom: 2, background: { r: 17, g: 73, b: 131, a: 128 }, extendWith };
    const result = extendImage(image, operation);
    expect(result).toMatchObject({ width: 528, height: 6 * pages, depth: "ushort", ...(pages > 1 ? { pageHeight: 6 } : {}) });
    const expected: number[] = [];
    for (let page = 0; page < pages; page++) for (let y = -1; y < 5; y++) for (let x = -3; x < 525; x++) {
      let sx = x, sy = y;
      if (extendWith === "copy") { sx = Math.max(0, Math.min(width - 1, x)); sy = Math.max(0, Math.min(pageHeight - 1, y)); }
      if (extendWith === "repeat") { sx = (x + width) % width; sy = (y + pageHeight) % pageHeight; }
      if (extendWith === "mirror") { sx = x < 0 ? -x - 1 : x >= width ? 2 * width - x - 1 : x; sy = y < 0 ? -y - 1 : y >= pageHeight ? 2 * pageHeight - y - 1 : y; }
      expected.push(...(sx < 0 || sx >= width || sy < 0 || sy >= pageHeight ? [17, 73, 131, 128].map(value => value * 257) : data16.subarray(((page * pageHeight + sy) * width + sx) * 4, ((page * pageHeight + sy) * width + sx) * 4 + 4)));
    }
    expect(Array.from(result.data16!)).toEqual(expected);
    expect(result.data).toEqual(Uint8Array.from(expected, value => Math.round(value / 257)));
    const memory = new Uint8Array(data.length * 3 + result.data.length * 3);
    memory.set(data); memory.set(new Uint8Array(data16.buffer), data.length);
    const original = memory.slice(0, data.length * 3), borrowed = new Uint8Array(4096);
    let end = original.length;
    const storage = {
      allocate: vi.fn((length: number) => { const position = end; end += length; return position; }),
      read: vi.fn(async (position: number, length: number) => {
        expect(length).toBeLessThanOrEqual(4096);
        borrowed.fill(0); borrowed.set(memory.subarray(position, position + length));
        return borrowed.subarray(0, length);
      }),
      write: vi.fn(async (position: number, bytes: Uint8Array) => { expect(bytes.length).toBeLessThanOrEqual(4096); memory.set(bytes, position); })
    };
    const { data: ignored, data16: ignored16, ...metadata } = image;
    const stored = await transformStoredImage({ ...metadata, position: 0, storedData16: { position: data.length, length: data16.length } }, storage, operation, new AbortController().signal);
    expect(stored.storedData16?.length).toBe(expected.length);
    expect(new Uint16Array(memory.slice(stored.storedData16!.position, stored.storedData16!.position + expected.length * 2).buffer)).toEqual(result.data16);
    expect(memory.slice(stored.position, stored.position + result.data.length)).toEqual(result.data);
    expect(memory.slice(0, original.length)).toEqual(original);
    expect(storage.allocate.mock.calls.map(([length]) => length).sort((a, b) => a - b)).toEqual([result.data.length, result.data.length * 2]);
    expect(Math.max(...storage.allocate.mock.invocationCallOrder)).toBeLessThan(Math.min(...storage.read.mock.invocationCallOrder, ...storage.write.mock.invocationCallOrder));
  });
}

it("rejects destination sample storage before reading or writing pixels", async () => {
  const failure = new Error("destination storage limit");
  let allocated = 0;
  const storage = { allocate(length: number) { allocated += length; if (allocated > 3 * 3 * 4) throw failure; return 0; }, read: vi.fn(), write: vi.fn() };
  await expect(transformStoredImage({ width: 1, height: 1, position: 0, storedData16: { position: 4, length: 4 }, format: "png", space: "b-w", channels: 1, depth: "ushort", density: 72, hasAlpha: false }, storage,
    { kind: "extend", top: 1, bottom: 1, left: 1, right: 1, background: { r: 0, g: 0, b: 0, a: 255 }, extendWith: "background" }, new AbortController().signal)).rejects.toBe(failure);
  expect(storage.read).not.toHaveBeenCalled(); expect(storage.write).not.toHaveBeenCalled();
});
