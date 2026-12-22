import { expect, it, vi } from "vitest";
import { decodeSunImage, decodeSunToStorage, readSunEntry, readSunFromSource } from "./sun-input.js";
import { decodeImage, readImageMetadata } from "./index.js";
import { readImageMetadataFromSource } from "./metadata-source.js";
import fixture from "../fixtures/sun-sequence.json";

it("matches recorded native scene bytes and exposes each scene through buffered and retained metadata", async () => {
  const bytes = Buffer.from(fixture.input, "hex"), signal = new AbortController().signal;
  const source = { size: bytes.length, read: async (position: number, length: number) => bytes.subarray(position, position + length) };
  const selections = [[0, 1, 2], [0], [1], [1, 2], [2, 0]];
  for (const [index, pages] of selections.entries()) {
    const decoded: Uint8Array[] = [], retained: Uint8Array[] = [];
    for (const page of pages) {
      const options = { page }, metadata = readImageMetadata(bytes, options);
      expect(metadata).toMatchObject({ width: 8, height: 2, pages: 3, size: bytes.length });
      expect(await readImageMetadataFromSource(source, signal, options)).toEqual(metadata);
      decoded.push(decodeImage(bytes, options).data);
      const backing = new Uint8Array(64);
      const storage = { allocate: () => 0, read: vi.fn(), write: async (position: number, data: Uint8Array) => { backing.set(data, position); } };
      await decodeSunToStorage(source, storage, signal, options);
      retained.push(backing);
    }
    expect(Buffer.concat(decoded).toString("hex")).toBe(fixture.cases[index]!.rgba);
    expect(Buffer.concat(retained).toString("hex")).toBe(fixture.cases[index]!.rgba);
  }
});

function frame(width: number, height: number, channels: number, value: number) {
  const stride = Math.ceil(width * channels / 2) * 2;
  const bytes = new Uint8Array(32 + stride * height), view = new DataView(bytes.buffer);
  [0x59a66a95, width, height, channels * 8, stride * height, channels === 1 ? 1 : 3, 0, 0]
    .forEach((field, index) => view.setUint32(index * 4, field));
  bytes.fill(value, 32);
  return bytes;
}

const first = frame(1, 1, 3, 10), second = frame(1025, 2, 4, 20);
const sequence = new Uint8Array([...first, ...second, ...frame(3, 1, 1, 30)]);

it("skips palettes and compressed payload lengths between records", async () => {
  const palette = new Uint8Array(37), header = new DataView(palette.buffer);
  [0x59a66a95, 1, 1, 8, 2, 1, 1, 3].forEach((field, index) => header.setUint32(index * 4, field));
  palette.set([11, 22, 33, 0, 0], 32);
  const rle = new Uint8Array(35), rleHeader = new DataView(rle.buffer);
  [0x59a66a95, 3, 1, 8, 3, 2, 0, 0].forEach((field, index) => rleHeader.setUint32(index * 4, field));
  rle.set([128, 3, 42], 32);
  const bytes = new Uint8Array([...first, ...palette, ...rle, ...first]);
  const source = { size: bytes.length, read: async (position: number, length: number) => bytes.subarray(position, position + length) };
  for (const [page, expected] of [[1, [11, 22, 33, 255]], [2, [42, 42, 42, 255, 42, 42, 42, 255, 42, 42, 42, 255]], [3, [10, 10, 10, 255]]] as const) {
    const image = decodeSunImage(bytes, { page });
    expect(image.pages).toBe(4);
    expect([...image.data]).toEqual(expected);
    const backing = new Uint8Array(expected.length);
    await decodeSunToStorage(source, { allocate: () => 0, read: vi.fn(), write: async (position, data) => { backing.set(data, position); } }, new AbortController().signal, { page });
    expect([...backing]).toEqual(expected);
  }
});

it("scans mixed layouts using header reads and decodes only the selected raster in bounded chunks", async () => {
  const borrowed = new Uint8Array(4096), read = vi.fn(async (position: number, length: number) => {
    expect(length).toBeLessThanOrEqual(4096);
    borrowed.fill(0); borrowed.set(sequence.subarray(position, position + length));
    return borrowed.subarray(0, length);
  });
  const source = { size: sequence.length, read }, signal = new AbortController().signal;
  const entry = await readSunFromSource(source, signal, { page: 1 });
  expect(entry.metadata).toMatchObject({ pages: 3, width: 1025, height: 2, channels: 4, size: sequence.length });
  expect(read.mock.calls).toEqual([[0, 32, { signal }], [first.length, 32, { signal }], [first.length + second.length, 32, { signal }]]);
  read.mockClear();
  const backing = new Uint8Array(1025 * 2 * 4 + 7);
  const storage = { allocate: vi.fn(() => 7), read: vi.fn(), write: vi.fn(async (position: number, bytes: Uint8Array) => { backing.set(bytes, position); }) };
  const stored = await decodeSunToStorage(source, storage, signal, { page: 1 });
  expect(stored).toMatchObject({ position: 7, ...entry.metadata });
  expect(backing.subarray(7)).toEqual(decodeSunImage(sequence, { page: 1 }).data);
  expect(backing.subarray(7).every(value => value === 20)).toBe(true);
  expect([...decodeSunImage(sequence, { page: 2 }).data]).toEqual([30, 30, 30, 255, 30, 30, 30, 255, 30, 30, 30, 255]);
  expect(readSunEntry(first).metadata.pages).toBeUndefined();
  expect([...decodeSunImage(first).data]).toEqual([10, 10, 10, 255]);
});

it.each([-1, 0.5, 3, Infinity])("rejects unavailable page %s", async page => {
  expect(() => readSunEntry(sequence, { page })).toThrow("SUN page out of range");
  await expect(readSunFromSource({ size: sequence.length, read: async (position, length) => sequence.subarray(position, position + length) }, new AbortController().signal, { page })).rejects.toThrow("SUN page out of range");
});

it("rejects incomplete later records and selected-frame pixel limits before allocation", async () => {
  for (const bytes of [sequence.subarray(0, first.length + 10), sequence.subarray(0, sequence.length - 1)]) {
    expect(() => decodeSunImage(bytes)).toThrow("Truncated SUN");
    await expect(readSunFromSource({ size: bytes.length, read: async (position, length) => bytes.subarray(position, position + length) }, new AbortController().signal)).rejects.toThrow("Truncated SUN");
  }
  const storage = { allocate: vi.fn(), read: vi.fn(), write: vi.fn() };
  const options = { page: 1, limitInputPixels: 2049 };
  expect(() => decodeSunImage(sequence, options)).toThrow("pixel limit");
  await expect(decodeSunToStorage({ size: sequence.length, read: async (position, length) => sequence.subarray(position, position + length) }, storage, new AbortController().signal, options)).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
});

it("rejects short header reads and stops at cancellation during scanning", async () => {
  const controller = new AbortController(), storage = { allocate: vi.fn(), read: vi.fn(), write: vi.fn() };
  await expect(readSunFromSource({ size: sequence.length, read: async () => new Uint8Array(31) }, controller.signal)).rejects.toThrow("Truncated SUN header");
  const read = vi.fn(async (position: number, length: number) => {
    controller.abort(new Error("cancelled"));
    return sequence.subarray(position, position + length);
  });
  await expect(decodeSunToStorage({ size: sequence.length, read }, storage, controller.signal)).rejects.toThrow("cancelled");
  expect(read).toHaveBeenCalledTimes(1);
  expect(storage.allocate).not.toHaveBeenCalled();
  expect(() => decodeSunImage(sequence, { signal: controller.signal })).toThrow("cancelled");
});
