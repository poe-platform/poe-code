import { expect, it } from "vitest";
import { decodeHeifImage, encodeHeifImage, readHeifMetadata } from "./codecs/heif.js";
import { encodeHeifFromStorage } from "./codecs/heif-storage.js";
import type { RgbaImage } from "./ast.js";

for (const format of ["avif", "heic", "heif"] as const) for (const bitsPerSample of [8, 10, 12]) {
  it(`encodes ${bitsPerSample}-bit ${format} or rejects unsupported HEVC depth`, async () => {
    const image: RgbaImage = {
      width: 8, height: 6, data: Uint8Array.from({ length: 8 * 6 * 4 }, (_, i) => i % 4 === 3 ? 255 : i * 13 % 256),
      format: "pam", space: "srgb", channels: 3, hasAlpha: false, density: 72, depth: "uchar", bitsPerSample
    };
    const options = { format, quality: 75 };
    const retained = async () => {
      const chunks: Uint8Array[] = [];
      for await (const chunk of encodeHeifFromStorage({ ...image, position: 0 }, {
        allocate() { throw new Error("Unexpected allocation"); },
        async write() { throw new Error("Unexpected write"); },
        async read(position, length) {
          expect(length).toBeLessThanOrEqual(4096);
          return image.data.slice(position, position + length);
        }
      }, new AbortController().signal, options)) chunks.push(chunk);
      return Buffer.concat(chunks);
    };
    if (format !== "avif" && bitsPerSample > 8) {
      expect(() => encodeHeifImage(image, options)).toThrow(`HEVC encoder does not support ${bitsPerSample}-bit output`);
      await expect(retained()).rejects.toThrow(`HEVC encoder does not support ${bitsPerSample}-bit output`);
      return;
    }
    const buffered = encodeHeifImage(image, options);
    expect(await retained()).toEqual(Buffer.from(buffered));
    expect(readHeifMetadata(buffered).bitsPerSample).toBe(bitsPerSample);
    const configuration = Buffer.from(buffered).indexOf(format === "avif" ? "av1C" : "hvcC");
    expect(configuration).toBeGreaterThan(0);
    if (format === "avif") {
      expect(buffered[configuration + 6]! & 0x60).toBe(bitsPerSample === 12 ? 0x60 : bitsPerSample === 10 ? 0x40 : 0);
    } else {
      expect(buffered[configuration + 21]! & 7).toBe(0);
      expect(buffered[configuration + 22]! & 7).toBe(0);
    }
    const decoded = decodeHeifImage(buffered);
    expect(decoded.depth).toBe(bitsPerSample > 8 ? "ushort" : "uchar");
    expect(decoded.data16 !== undefined).toBe(bitsPerSample > 8);
  });
}

it.each([[9, 10], [11, 12], [16, 12]])("maps requested depth %i to AVIF depth %i", (requested, encoded) => {
  const image: RgbaImage = { width: 1, height: 1, data: Uint8Array.of(0, 128, 255, 255),
    format: "pam", space: "srgb", channels: 3, hasAlpha: false, density: 72, depth: "uchar", bitsPerSample: requested };
  expect(readHeifMetadata(encodeHeifImage(image, { format: "avif" })).bitsPerSample).toBe(encoded);
});

it.each([10, 12])("preserves source precision and alpha in %i-bit AVIF", async bitsPerSample => {
  const data16 = Uint16Array.from({ length: 8 * 6 * 4 }, (_, i) => i % 4 === 3 ? 32768 : 32768 + Math.floor(i / 4) * 16);
  const image: RgbaImage = { width: 8, height: 6, data: Uint8Array.from(data16, value => Math.round(value / 257)), data16,
    format: "pam", space: "srgb", channels: 4, hasAlpha: true, density: 72, depth: "ushort", bitsPerSample };
  const options = { format: "avif", lossless: true } as const;
  const buffered = encodeHeifImage(image, options);
  const backing = new Uint8Array(data16.length * 2), samples = new DataView(backing.buffer);
  data16.forEach((value, index) => samples.setUint16(index * 2, value, true));
  const chunks: Uint8Array[] = [];
  for await (const chunk of encodeHeifFromStorage({ ...image, position: backing.length, storedData16: { position: 0, length: data16.length } }, {
    allocate() { throw new Error("Unexpected allocation"); },
    async write() { throw new Error("Unexpected write"); },
    async read(position, length) {
      expect(length).toBeLessThanOrEqual(4096);
      return backing.slice(position, position + length);
    }
  }, new AbortController().signal, options)) chunks.push(chunk);
  expect(Buffer.concat(chunks)).toEqual(Buffer.from(buffered));
  const decoded = decodeHeifImage(buffered);
  expect(decoded.hasAlpha).toBe(true);
  expect(decoded.data16![3]).toBe(32768);
  const reduced = encodeHeifImage({ ...image, data16: Uint16Array.from(image.data, value => value * 257) }, options);
  expect(buffered).not.toEqual(reduced);
});
