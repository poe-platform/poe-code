import { readFileSync } from "node:fs";
import { expect, it, vi } from "vitest";
import { readImageMetadata } from "./codecs/index.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";

function source(bytes: Uint8Array) {
  const borrowed = new Uint8Array(4096);
  return {
    size: bytes.length,
    borrowed,
    read: vi.fn(async (position: number, length: number) => {
      expect(length).toBeLessThanOrEqual(4096);
      borrowed.fill(0);
      borrowed.set(bytes.subarray(position, position + length));
      return borrowed.subarray(0, length);
    }),
    close: vi.fn()
  };
}

it("reuses the cached TIFF page for complete EXIF/GPS metadata", async () => {
  const bytes = readFileSync(new URL("./fixtures/tiff/custom-dir-exif-gps.tiff", import.meta.url));
  const input = source(bytes), expected = readImageMetadata(bytes);
  expect(expected.exif!.length).toBeGreaterThan(1000);
  const actual = await readImageMetadataFromSource(input, new AbortController().signal);
  input.borrowed.fill(0);
  expect(actual).toEqual(expected);
  // Format detection plus one TIFF page, without a backing read per EXIF entry.
  expect(input.read.mock.calls.length).toBeLessThanOrEqual(4);
  expect(input.close).not.toHaveBeenCalled();
});

// A full 4 KiB EXIF value begins just before a source page boundary. Include
// GPS and interoperability directories, with classic and BigTIFF pointers.
function crossingExif(little: boolean, big: boolean) {
  const bytes = new Uint8Array(9000), view = new DataView(bytes.buffer);
  const countSize = big ? 8 : 2, entrySize = big ? 20 : 12, offsetSize = big ? 8 : 4;
  const number = (at: number, length: number, value: number) => {
    if (length === 8) view.setBigUint64(at, BigInt(value), little);
    else if (length === 4) view.setUint32(at, value, little);
    else view.setUint16(at, value, little);
  };
  const directory = (at: number, entries: [number, number, number, number][]) => {
    number(at, countSize, entries.length);
    entries.forEach(([tag, type, count, value], index) => {
      const entry = at + countSize + index * entrySize;
      number(entry, 2, tag); number(entry + 2, 2, type);
      number(entry + 4, offsetSize, count);
      number(entry + (big ? 12 : 8), type === 3 ? 2 : offsetSize, value);
    });
  };
  bytes.set(little ? [73, 73] : [77, 77]);
  number(2, 2, big ? 43 : 42);
  if (big) number(4, 2, 8);
  number(big ? 8 : 4, offsetSize, 16);
  const pointer = big ? 18 : 4;
  directory(16, [[256, 3, 1, 1], [257, 3, 1, 1], [262, 3, 1, 1], [34665, pointer, 1, 256], [34853, pointer, 1, 384]]);
  directory(256, [[37510, 7, 4100, 4094], [40965, pointer, 1, 512]]);
  directory(384, [[0, 1, 4, 0]]);
  bytes.set([2, 3, 0, 0], 384 + countSize + (big ? 12 : 8));
  directory(512, [[1, 2, 4, 0]]);
  bytes.set([82, 57, 56, 0], 512 + countSize + (big ? 12 : 8));
  const payload = bytes.subarray(4094, 8194);
  for (let index = 0; index < payload.length; index++) payload[index] = index % 251;
  return { bytes, payload, number, countSize };
}

for (const little of [false, true]) for (const big of [false, true]) {
  it(`preserves cross-page EXIF and borrowed buffers (little=${little}, big=${big})`, async () => {
    const { bytes, payload } = crossingExif(little, big), input = source(bytes);
    const expected = readImageMetadata(bytes);
    // Check the complete relocated payload independently of metadata equivalence.
    expect(expected.exif!.subarray(8, 8 + payload.length)).toEqual(payload);
    const actual = await readImageMetadataFromSource(input, new AbortController().signal);
    input.borrowed.fill(0);
    expect(actual).toEqual(expected);
    expect(input.read.mock.calls.length).toBeLessThanOrEqual(7);
    expect(input.close).not.toHaveBeenCalled();
  });
}

for (const malformed of ["pointer", "directory", "payload", "limit"] as const) {
  it(`preserves malformed EXIF ${malformed} handling`, async () => {
    const { bytes, number, countSize } = crossingExif(true, false);
    if (malformed === "pointer") number(16 + countSize + 3 * 12 + 8, 4, bytes.length - 1);
    if (malformed === "directory") number(256, countSize, 4097);
    if (malformed === "payload") number(256 + countSize + 8, 4, bytes.length - 1);
    if (malformed === "limit") number(256 + countSize + 4, 4, 32 * 1024 * 1024);
    const input = source(bytes), expected = readImageMetadata(bytes);
    expect(expected.exif!.length).toBeLessThan(100);
    expect(await readImageMetadataFromSource(input, new AbortController().signal)).toEqual(expected);
    expect(input.close).not.toHaveBeenCalled();
  });
}

for (const failure of ["short", "error", "cancel"] as const) {
  it(`propagates ${failure} reads at the EXIF payload page`, async () => {
    const { bytes } = crossingExif(true, false), input = source(bytes);
    const controller = new AbortController(), reason = new Error("EXIF source failed");
    const read = input.read.getMockImplementation()!;
    input.read.mockImplementation(async (position, length) => {
      if (position >= 4094) {
        if (failure === "short") return new Uint8Array(length - 1);
        if (failure === "error") throw reason;
        controller.abort(reason);
      }
      return read(position, length);
    });
    const result = readImageMetadataFromSource(input, controller.signal);
    if (failure === "short") await expect(result).rejects.toThrow("Truncated TIFF");
    else await expect(result).rejects.toBe(reason);
    expect(input.close).not.toHaveBeenCalled();
  });
}

it("rejects an already cancelled source without reading", async () => {
  const input = source(crossingExif(true, false).bytes), reason = new Error("cancelled");
  await expect(readImageMetadataFromSource(input, AbortSignal.abort(reason))).rejects.toBe(reason);
  expect(input.read).not.toHaveBeenCalled();
  expect(input.close).not.toHaveBeenCalled();
});
