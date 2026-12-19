import { describe, expect, it } from "vitest";
import { decodeHeifImage, encodeHeifImage, readHeifMetadata } from "./codecs/heif.js";
import { decodeImage, encodeImage } from "./codecs/index.js";
import { heifFixtures } from "./heif-fixtures.js";

it.each(Object.entries(heifFixtures))("decodes compressed %s primary pixels", (_format, fixture) => {
  const decoded = decodeHeifImage(Buffer.from(fixture, "base64"));
  expect(decoded).toMatchObject({ width: 70, height: 46 });
  expect(decoded.data.length).toBe(70 * 46 * 4);
  expect(new Set(decoded.data).size).toBeGreaterThan(100);
});

it.each(["heic", "heif", "avif"] as const)("encodes real %s pixels", format => {
  const input = decodeImage(undefined, { create: { width: 16, height: 16, channels: 4, background: "red" } });
  const bytes = encodeHeifImage(input, { format, quality: 100 });
  expect(new TextDecoder().decode(bytes)).not.toContain("POEHEIF1");
  const decoded = decodeHeifImage(bytes);
  expect(decoded).toMatchObject({ width: 16, height: 16 });
  expect(decoded.data[0]).toBeGreaterThan(250);
  expect(decoded.data[1]).toBeLessThan(5);
  expect(decoded.data[2]).toBeLessThan(5);
  expect(decoded.data[3]).toBe(255);
});

// Recorded with Pillow 12.1 / libavif and pillow-heif 1.1.1, outside the test runner.
const samples = {
  heic: [[52, 48, 45, 255], [225, 56, 61, 255], [48, 66, 44, 255], [69, 64, 45, 255]],
  avif: [[49, 47, 50, 255], [228, 61, 63, 255], [51, 70, 50, 255], [76, 59, 52, 255]]
};
it.each(["heic", "avif"] as const)("matches recorded %s primary pixels", format => {
  const decoded = decodeHeifImage(Buffer.from(heifFixtures[format], "base64"));
  for (const [index, [x, y]] of [[0, 0], [35, 23], [69, 45], [20, 10]].entries())
    for (let channel = 0; channel < 4; channel++)
      expect(Math.abs(decoded.data[(y! * 70 + x!) * 4 + channel]! - samples[format][index]![channel]!)).toBeLessThanOrEqual(2);
});

import { readFileSync } from "node:fs";
import { decodePngImage } from "./codecs/png.js";
import { decodeHeifToStorage, encodeHeifFromStorage } from "./codecs/heif-storage.js";
import type { ImageByteStorage } from "./codecs/png-storage.js";

const alphaInput = readFileSync(new URL("./fixtures/avif/alpha-profile.avif", import.meta.url));
const alphaReference = decodePngImage(readFileSync(new URL("./fixtures/avif/alpha-profile.png", import.meta.url)));
it("retains AVIF alpha and ICC against the native decoded reference", () => {
  const decoded = decodeHeifImage(alphaInput);
  expect(decoded).toMatchObject({ width: 64, height: 48, hasAlpha: true });
  expect([...decoded.icc!]).toEqual([...alphaReference.icc!]);
  for (let i = 0; i < decoded.data.length; i++)
    expect(Math.abs(decoded.data[i]! - alphaReference.data[i]!), `sample ${i}`).toBeLessThanOrEqual(i % 4 === 3 ? 0 : 1);
});

function storage(): ImageByteStorage & { bytes: Uint8Array } {
  return {
    bytes: new Uint8Array(0),
    allocate(length) { const position = this.bytes.length, next = new Uint8Array(position + length); next.set(this.bytes); this.bytes = next; return position; },
    async read(position, length) { expect(length).toBeLessThanOrEqual(4096); return this.bytes.slice(position, position + length); },
    async write(position, bytes) { expect(bytes.length).toBeLessThanOrEqual(4096); this.bytes.set(bytes, position); }
  };
}
it("decodes and re-encodes retained AVIF in bounded chunks with exact alpha and ICC", async () => {
  const backing = storage(), signal = new AbortController().signal;
  const image = await decodeHeifToStorage({ size: alphaInput.length, async read(position, length) {
    expect(length).toBeLessThanOrEqual(4096); return alphaInput.slice(position, position + length);
  } }, backing, signal);
  expect(backing.bytes).toEqual(decodeHeifImage(alphaInput).data);
  backing.bytes.set([32, 48, 176]);
  const chunks = [];
  for await (const bytes of encodeHeifFromStorage(image, backing, signal, { format: "avif", lossless: true })) {
    expect(bytes.length).toBeLessThanOrEqual(4096); chunks.push(bytes);
  }
  const decoded = decodeHeifImage(Buffer.concat(chunks));
  expect([...decoded.icc!]).toEqual([...alphaReference.icc!]);
  expect(decoded.data).toEqual(backing.bytes);
});
it("enforces pixel limits before retained writes and honors cancellation", async () => {
  const source = { size: alphaInput.length, async read(position: number, length: number) { return alphaInput.slice(position, position + length); } };
  await expect(decodeHeifToStorage(source, storage(), new AbortController().signal, { limitInputPixels: 64 })).rejects.toThrow("pixel limit");
  const abort = new AbortController(); abort.abort(new Error("cancelled"));
  await expect(decodeHeifToStorage(source, storage(), abort.signal)).rejects.toThrow("cancelled");
  const image = decodeImage(undefined, { create: { width: 1, height: 1, channels: 4, background: "red" } });
  expect(() => encodeHeifImage({ ...image, width: 16777217 })).toThrow("megapixel limit");
});

// Nontrivial RGB values expose rounding in an intermediate YCbCr conversion.
describe.each([
  ["color", [32, 48, 176, 56, 80, 176, 1, 127, 253, 254, 128, 2]],
  ["gray", [0, 0, 0, 17, 17, 17, 127, 127, 127, 255, 255, 255]]
] as const)("lossless AVIF %s samples", (_name, rgb) => {
  it.each([false, true])("preserves RGBA with alpha=%s", hasAlpha => {
    const input = { ...decodeImage(undefined, { create: { width: 2, height: 2, channels: 4, background: "red" } }), hasAlpha };
    input.data.set(rgb.flatMap((value, index) => index % 3 === 2
      ? [value, hasAlpha ? [0, 85, 170, 255][Math.floor(index / 3)]! : 255] : [value]));
    const encoded = encodeImage(input, { format: "avif", lossless: true }).data;
    expect(decodeImage(encoded).data).toEqual(input.data);
    expect(readHeifMetadata(encoded).properties?.["heic:cicp"]).toBe("1/13/0/1");
    const configuration = Buffer.from(encoded).indexOf("av1C");
    expect(configuration).toBeGreaterThan(0);
    expect(encoded[configuration + 6]! & 28).toBe(0); // Color 4:4:4, no monochrome/subsampling bits.
  });
});

it("keeps color primaries and transfer while lossless AVIF requires full-range RGB 4:4:4", () => {
  const input = { ...decodeImage(undefined, { create: { width: 1, height: 1, channels: 4, background: "red" } }),
    properties: { "heic:cicp": "9/16/9/0" } };
  input.data.set([32, 48, 176, 85]);
  const encoded = encodeImage(input, { format: "avif", lossless: true, chromaSubsampling: "4:2:0" }).data;
  expect(readHeifMetadata(encoded).properties?.["heic:cicp"]).toBe("9/16/0/1");
  expect(decodeImage(encoded).data).toEqual(input.data);
});
