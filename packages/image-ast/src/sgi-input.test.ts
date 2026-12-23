import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it, vi } from "vitest";

import { PagedStorage } from "@poe-code/safe-fs/storage";
import { decodeImage, readImageMetadata, decodeImageToStorage, readImageMetadataFromSource } from "./index.js";
import fixtures from "../../../tests/fixtures/media/sgi-input-fixtures.json" with { type: "json" };
import fixtures16 from "../../../tests/fixtures/media/sgi16-input-fixtures.json" with { type: "json" };

const input = () => new Uint8Array(Buffer.from(fixtures.rowssgi.input, "base64"));
const source = (bytes: Uint8Array) => ({ size: bytes.length, read: vi.fn(async (offset: number, length: number) => bytes.subarray(offset, offset + length)) });

it("reads native SGI metadata through both input paths", async () => {
  const bytes = input(), metadata = readImageMetadata(bytes);
  expect(metadata).toMatchObject({ format: "sgi", width: 3, height: 2, channels: 3, hasAlpha: false, size: bytes.length });
  expect(await readImageMetadataFromSource(source(bytes), new AbortController().signal)).toEqual(metadata);
});

for (const retained of [false, true]) {
  async function decode(bytes: Uint8Array) {
    if (!retained) return decodeImage(bytes);
    const fixtureFs1 = createMemoryFuseFileSystem();
    onTestFinished(() => fixtureFs1.destroy());
    const signal = new AbortController().signal, storage = new PagedStorage({ fs: fixtureFs1, cwd: "/", env: {}, signal });
    try {
      const image = await decodeImageToStorage(source(bytes), storage, signal);
      const data16 = image.storedData16 ? new Uint16Array((await storage.read(image.storedData16.position, image.storedData16.length * 2)).slice().buffer) : undefined;
      return { ...image, data: await storage.read(image.position, image.width * image.height * 4), data16 };
    } finally { await storage.close(); }
  }

  it(`decodes native bottom-up SGI rows (${retained})`, async () => {
    expect((await decode(input())).data).toEqual(Uint8Array.from(Buffer.from("ff0000ff00ff00ff0000ffffffee00ff991177ff245384ff", "hex")));
  });

  // ImageMagick 7.1.2-35 Q16-HDRI, repeated twice: -depth 16 -compress None sgi:-.
  it.each(Object.entries(fixtures16))(`preserves native 16-bit %s SGI samples (${retained})`, async (_, fixture) => {
    const bytes = Uint8Array.from(Buffer.from(fixture.input, "hex")), rgba = Buffer.from(fixture.rgba, "hex");
    const expected = Uint16Array.from({ length: rgba.length / 2 }, (_, i) => rgba.readUInt16BE(i * 2));
    const decoded = await decode(bytes);
    expect(decoded.data16).toEqual(expected);
    expect(decoded.data).toEqual(Uint8Array.from(expected, value => Math.round(value / 257)));
    const metadata = readImageMetadata(bytes);
    expect(metadata).toMatchObject({ depth: "ushort", bitsPerSample: 16, width: 3, height: 2 });
    expect(await readImageMetadataFromSource(source(bytes), new AbortController().signal)).toEqual(metadata);
    await expect(decode(bytes.subarray(0, bytes.length - 1))).rejects.toThrow("Truncated SGI");
  });

  it(`decodes 16-bit grayscale with a separate alpha plane (${retained})`, async () => {
    const native = Buffer.from(fixtures16.ga.input, "hex"), bytes = new Uint8Array(536);
    bytes.set(native.subarray(0, 524)); bytes.set(native.subarray(548), 524); bytes[11] = 2;
    const rgba = Buffer.from(fixtures16.ga.rgba, "hex");
    expect((await decode(bytes)).data16).toEqual(Uint16Array.from({ length: 24 }, (_, i) => rgba.readUInt16BE(i * 2)));
  });

  it.each([1, 2, 3, 4])(`decodes verbatim SGI with %i channels (${retained})`, async channels => {
    const bytes = new Uint8Array(512 + 2 * channels); bytes.set(input().subarray(0, 512));
    const view = new DataView(bytes.buffer);
    bytes[2] = 0; view.setUint16(6, 1); view.setUint16(8, 2); view.setUint16(10, channels);
    bytes.set([10, 20, 30, 40, 50, 60, 70, 80].slice(0, channels * 2), 512);
    expect((await decode(bytes)).data).toEqual(Uint8Array.from([
      20, channels < 3 ? 20 : 40, channels < 3 ? 20 : 60, channels % 2 ? 255 : channels * 20,
      10, channels < 3 ? 10 : 30, channels < 3 ? 10 : 50, channels % 2 ? 255 : channels * 20 - 10
    ]));
  });

  it(`rejects invalid SGI row tables and RLE packets (${retained})`, async () => {
    for (const length of [100, 511, 550, input().length - 1]) await expect(decode(input().subarray(0, length))).rejects.toThrow("SGI");
    for (const [tableOffset, value] of [[512, 511], [512, 0xffffffff], [536, 0], [536, 0xffffffff]]) {
      const bytes = input(); new DataView(bytes.buffer).setUint32(tableOffset!, value!);
      await expect(decode(bytes)).rejects.toThrow("SGI");
    }
    for (const marker of [0, 4, 132]) {
      const bytes = input(), view = new DataView(bytes.buffer); bytes[view.getUint32(512)] = marker;
      await expect(decode(bytes)).rejects.toThrow("SGI");
    }
    const bytes = input(), view = new DataView(bytes.buffer);
    view.setUint32(536, view.getUint32(536) - 1);
    await expect(decode(bytes)).rejects.toThrow("SGI");
  });

  it.each([[2, 2], [3, 0], [3, 2], [3, 3], [5, 0], [7, 0], [11, 5], [107, 1]])(`rejects invalid SGI header field %i=%i (${retained})`, async (offset, value) => {
    const bytes = input(); bytes[offset] = value;
    await expect(decode(bytes)).rejects.toThrow("SGI");
  });
}

it.each([8, 16])("checks %i-bit SGI pixel limits before allocation, cancellation and short reads", async depth => {
  const bytes = depth === 8 ? input() : Uint8Array.from(Buffer.from(fixtures16.rgb.input, "hex")), signal = new AbortController().signal;
  const storage = { allocate: vi.fn(() => 0), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  expect(() => decodeImage(bytes, { limitInputPixels: 5 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(source(bytes), storage, signal, { limitInputPixels: 5 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  const controller = new AbortController(); controller.abort(new Error("cancelled"));
  await expect(decodeImageToStorage(source(bytes), storage, controller.signal)).rejects.toThrow("cancelled");
  const short = source(bytes);
  short.read.mockImplementation(async (offset, length) => bytes.subarray(offset, offset + length - Number(length === bytes.length)));
  await expect(decodeImageToStorage(short, storage, signal)).rejects.toThrow("Truncated SGI");
});

it.each([1, 2])("decodes wide SGI rows with borrowed source pages and bounded output chunks (%i bytes)", async sampleBytes => {
  const width = 3001, bytes = new Uint8Array(512 + width * 2 * 3 * sampleBytes); bytes.set(input().subarray(0, 512));
  bytes[2] = 0; bytes[3] = sampleBytes; new DataView(bytes.buffer).setUint16(6, width);
  for (let i = 512; i < bytes.length; i++) bytes[i] = i % 256;
  const signal = new AbortController().signal, retained = source(bytes), scratch = new Uint8Array(4096);
  retained.read.mockImplementation(async (offset, length) => {
    scratch.fill(0); scratch.set(bytes.subarray(offset, offset + length)); return scratch.subarray(0, length);
  });
  const fixtureFs2 = createMemoryFuseFileSystem();
  onTestFinished(() => fixtureFs2.destroy());
  const storage = new PagedStorage({ fs: fixtureFs2, cwd: "/", env: {}, signal }), write = vi.spyOn(storage, "write");
  try {
    const image = await decodeImageToStorage(retained, storage, signal), decoded = decodeImage(bytes), expected = decoded.data;
    for (let offset = 0; offset < expected.length; offset += 4096) {
      const length = Math.min(4096, expected.length - offset);
      expect(await storage.read(image.position + offset, length)).toEqual(expected.subarray(offset, offset + length));
    }
    if (decoded.data16) {
      const wide = new Uint8Array(decoded.data16.buffer);
      for (let offset = 0; offset < wide.length; offset += 4096) {
        const length = Math.min(4096, wide.length - offset);
        expect(await storage.read(image.storedData16!.position + offset, length)).toEqual(wide.subarray(offset, offset + length));
      }
    }
    expect(Math.max(...retained.read.mock.calls.map(([, length]) => length))).toBeLessThanOrEqual(4096);
    expect(Math.max(...write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
  } finally { await storage.close(); }
});

it("charges 16-bit SGI storage before pixel reads and observes cancellation between writes", async () => {
  const bytes = Uint8Array.from(Buffer.from(fixtures16.rgb.input, "hex")), retained = source(bytes);
  const controller = new AbortController(), { signal } = controller;
  const storage = { allocate: vi.fn(() => { throw new Error("byte limit"); }), write: vi.fn(async () => {}), read: vi.fn(async () => new Uint8Array()) };
  expect(() => decodeImage(bytes, { limitInputPixels: 5 })).toThrow("pixel limit");
  await expect(decodeImageToStorage(retained, storage, signal, { limitInputPixels: 5 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  retained.read.mockClear();
  await expect(decodeImageToStorage(retained, storage, signal)).rejects.toThrow("byte limit");
  expect(storage.allocate).toHaveBeenCalledWith(6 * 12);
  expect(retained.read.mock.calls.every(([offset, length]) => offset + length <= 512)).toBe(true);
  storage.allocate.mockImplementation(() => 0);
  storage.write.mockImplementation(async () => { controller.abort(new Error("cancel SGI")); });
  await expect(decodeImageToStorage(retained, storage, signal)).rejects.toThrow("cancel SGI");
  expect(storage.write).toHaveBeenCalledTimes(1);
});

it.each([3, 4])("reads tall planar SGI in bounded pages instead of once per row (%i channels)", async channels => {
  const width = 8, height = 1000, pixels = width * height;
  const bytes = new Uint8Array(512 + pixels * channels), expected = new Uint8Array(pixels * 4);
  bytes.set(input().subarray(0, 512)); bytes[2] = 0;
  const view = new DataView(bytes.buffer);
  view.setUint16(6, width); view.setUint16(8, height); view.setUint16(10, channels);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const output = ((height - 1 - y) * width + x) * 4;
    expected[output + 3] = 255;
    for (let channel = 0; channel < channels; channel++) {
      const value = (x * 17 + y * 29 + channel * 67) % 256;
      bytes[512 + channel * pixels + y * width + x] = value;
      expected[output + channel] = value;
    }
  }
  const retained = source(bytes), borrowed = new Uint8Array(4096), output = new Uint8Array(expected.length);
  retained.read.mockImplementation(async (offset, length) => {
    borrowed.fill(0); borrowed.set(bytes.subarray(offset, offset + length));
    return borrowed.subarray(0, length);
  });
  const write = vi.fn(async (offset: number, data: Uint8Array) => { output.set(data, offset); });
  const storage = { allocate: vi.fn(() => 0), write, read: vi.fn(async () => new Uint8Array()) };
  const signal = new AbortController().signal;
  await expect(decodeImageToStorage(retained, storage, signal, { limitInputPixels: pixels - 1 })).rejects.toThrow("pixel limit");
  expect(storage.allocate).not.toHaveBeenCalled();
  retained.read.mockClear();
  await decodeImageToStorage(retained, storage, signal, { limitInputPixels: pixels });
  expect(output).toEqual(expected);
  // A fixed 4 KiB source budget shared across planes; boundaries may overlap.
  expect(retained.read.mock.calls.length).toBeLessThanOrEqual(Math.ceil(bytes.length / 1024) + channels + 2);
  expect(Math.max(...retained.read.mock.calls.map(([, length]) => length)) * channels).toBeLessThanOrEqual(4096);
  expect(Math.max(...write.mock.calls.map(([, chunk]) => chunk.length))).toBeLessThanOrEqual(4096);
});
