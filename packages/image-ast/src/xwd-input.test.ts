import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it, vi } from "vitest";

import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeImage, readImageMetadata, decodeImageToStorage, readImageMetadataFromSource } from "./index.js";
import fixtures from "../../../tests/fixtures/media/xwd-fixtures.json" with { type: "json" };
import indexedReference from "./fixtures/xwd-indexed.json" with { type: "json" };

const input = () => new Uint8Array(Buffer.from(fixtures.true, "base64"));
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (position: number, length: number) => bytes.subarray(position, position + length)) });

for (const reference of indexedReference.cases) {
  it(`decodes ${reference.name} with recorded native 16-bit palette values`, async () => {
    const bytes = new Uint8Array(Buffer.from(reference.input, "hex"));
    const expectedBytes = Buffer.from(reference.rgba16, "hex");
    const expected16 = new Uint16Array(expectedBytes.length / 2);
    for (let i = 0; i < expected16.length; i++) expected16[i] = expectedBytes.readUInt16BE(i * 2);
    const expected = Uint8Array.from(expected16, value => Math.round(value / 257));
    const decoded = decodeImage(bytes);
    expect(decoded).toMatchObject({ width: 3, height: 2, channels: 3, hasAlpha: false });
    expect(decoded.data).toEqual(expected);
    expect(decoded.data16).toEqual(expected16);

    const signal = new AbortController().signal, fs = createMemoryFuseFileSystem();
    onTestFinished(() => fs.destroy());
    const storage = new PagedStorage({ fs, cwd: "/", env: {}, signal });
    try {
      const stored = await decodeImageToStorage(source(bytes), storage, signal);
      expect(await storage.read(stored.position, expected.length)).toEqual(expected);
      expect(stored.storedData16?.length).toBe(expected16.length);
      expect(await storage.read(stored.storedData16!.position, expected16.byteLength)).toEqual(new Uint8Array(expected16.buffer));
    } finally { await storage.close(); }
  });
}

it("uses sparse StaticColor pixel IDs independently of palette record order", () => {
  const bytes = new Uint8Array(Buffer.from(indexedReference.cases[3]!.input, "hex"));
  const expected = Buffer.from(indexedReference.cases[3]!.rgba16, "hex");
  const view = new DataView(bytes.buffer);
  for (const [record, pixel] of [17, 231, 42].entries()) view.setUint32(105 + record * 12, pixel);
  bytes.set([17, 231, 42, 255, 42, 231, 17, 255], 141);
  const first = bytes.slice(105, 117);
  bytes.copyWithin(105, 129, 141);
  bytes.set(first, 129);
  const decoded = decodeImage(bytes);
  expect([...decoded.data16!]).toEqual(Array.from({ length: 24 }, (_, i) => expected.readUInt16BE(i * 2)));
});

it("reserves both indexed sample planes before reading the palette", async () => {
  const bytes = new Uint8Array(Buffer.from(indexedReference.cases[3]!.input, "hex")), retained = source(bytes);
  const storage = { allocate: vi.fn(() => { throw new Error("storage quota"); }), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  await expect(decodeImageToStorage(retained, storage, new AbortController().signal)).rejects.toThrow("storage quota");
  expect(storage.allocate).toHaveBeenCalledWith(3 * 2 * 12);
  expect(retained.read.mock.calls.every(([position]) => position === 0)).toBe(true);
});

for (const [name, encoded] of Object.entries(fixtures)) {
  it(`reads ${name} XWD metadata without reading pixels`, async () => {
    const bytes = new Uint8Array(Buffer.from(encoded, "base64")), retained = source(bytes);
    const metadata = readImageMetadata(bytes);
    expect(metadata).toMatchObject({ format: "xwd", width: 7, height: 3, channels: 3, hasAlpha: false, size: bytes.length });
    expect(await readImageMetadataFromSource(retained, new AbortController().signal)).toEqual(metadata);
    expect(retained.read.mock.calls.every(([position, length]) => position === 0 && length <= 138)).toBe(true);
  });
}

it.each([
  [0, 99], [0, 999], [8, 1], [12, 0], [16, 0], [20, 0], [24, 1], [28, 2],
  [44, 16], [48, 20], [52, 9], [56, 0], [56, 0xff00], [56, 0xf50000], [76, 1000]
])("rejects invalid or unsupported XWD header field %s=%s", async (offset, value) => {
  const bytes = input();
  new DataView(bytes.buffer).setUint32(offset, value);
  expect(() => decodeImage(bytes)).toThrow(/XWD/);
  await expect(readImageMetadataFromSource(source(bytes), new AbortController().signal)).rejects.toThrow(/XWD/);
});

it("rejects truncated pixels and missing palette entries", () => {
  expect(() => decodeImage(input().subarray(0, -1))).toThrow(/XWD/);
  const indexed = new Uint8Array(Buffer.from(fixtures.indexed, "base64"));
  indexed[149] = 4;
  expect(() => decodeImage(indexed)).toThrow(/XWD palette/);
});

it("uses palette pixel IDs rather than record order", () => {
  const indexed = new Uint8Array(Buffer.from(fixtures.indexed, "base64"));
  const first = indexed.slice(101, 113);
  indexed.copyWithin(101, 137, 149);
  indexed.set(first, 137);
  expect(decodeImage(indexed).data).toEqual(decodeImage(input()).data);
});

it("checks pixel limits before allocating backing and honors cancellation and short reads", async () => {
  const bytes = input(), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  expect(() => decodeImage(bytes, { limitInputPixels: 20 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(source(bytes), storage, signal, { limitInputPixels: 20 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  await expect(decodeImageToStorage(source(bytes), storage, controller.signal)).rejects.toThrow("cancelled");
  const short = source(bytes);
  short.read.mockImplementation(async (position, length) => bytes.subarray(position, position + length - Number(position > 0)));
  await expect(decodeImageToStorage(short, storage, signal)).rejects.toThrow(/Truncated XWD/);
});

it("decodes wide padded rows using bounded source and backing chunks", async () => {
  const width = 3001, stride = width * 3 + 1, bytes = new Uint8Array(101 + stride * 2);
  bytes.set(input().subarray(0, 101));
  const header = new DataView(bytes.buffer);
  header.setUint32(16, width); header.setUint32(20, 2); header.setUint32(48, stride);
  for (let y = 0; y < 2; y++) for (let x = 0; x < width; x++) bytes.set([x % 256, y * 123, 17], 101 + y * stride + x * 3);
  const retained = source(bytes), signal = new AbortController().signal;
  const fixtureFs1 = createMemoryFuseFileSystem();
  onTestFinished(() => fixtureFs1.destroy());
  const storage = new PagedStorage({ fs: fixtureFs1, cwd: "/", env: {}, signal });
  const write = vi.spyOn(storage, "write");
  try {
    const decoded = await decodeImageToStorage(retained, storage, signal);
    const expected = decodeImage(bytes).data;
    for (let offset = 0; offset < expected.length; offset += 4096) {
      const length = Math.min(4096, expected.length - offset);
      expect(await storage.read(decoded.position + offset, length)).toEqual(expected.subarray(offset, offset + length));
    }
    expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    expect(Math.max(...write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  } finally { await storage.close(); }
});
