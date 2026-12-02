import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "./index.js";
import { readJpegMetadata } from "./jpeg.js";
import { readJpegMetadataFromSource } from "./jpeg-input-storage.js";
import { jpegIptcPayload, readJpegIptc } from "./iptc.js";
import { jpegPhotoshopPayload, readJpegPhotoshop } from "./photoshop.js";

const jpeg = new Uint8Array(readFileSync(new URL("../fixtures/jpeg-photoshop.jpg", import.meta.url)));
const profile = jpeg.slice(2010, 5136);
const raster = { width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255), format: "jpeg", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false } as const;

it("reads owned Photoshop resource bytes through buffered and bounded stored metadata", async () => {
  expect(createHash("sha256").update(profile).digest("hex")).toBe("046fa8f4afb18086557aae9955059b47e6d6a578b231479e29133b5419c0ead1");
  const source = { size: jpeg.length, async read(at: number, length: number) {
    expect(length).toBeLessThanOrEqual(4096);
    return jpeg.slice(at, at + length);
  } };
  for (const image of [readJpegMetadata(jpeg), await readJpegMetadataFromSource(source, new AbortController().signal), decodeImage(jpeg)]) {
    expect(image.photoshop).toEqual(profile);
    expect(image.iptc).toBeUndefined();
  }
});

it.each([false, true])("retains opaque resources through JPEG decode and encode (progressive=%s)", jpegProgressive => {
  const bytes = encodeImage({ ...raster, density: 300, photoshop: profile }, { format: "jpeg", jpegProgressive }).data;
  expect(decodeImage(bytes).photoshop).toEqual(profile);
});

it("updates IPTC once while retaining opaque blocks and removes only IPTC when requested", () => {
  const old = Uint8Array.of(28, 2, 80, 0, 1, 65), updated = Uint8Array.of(28, 2, 80, 0, 1, 66);
  const block = jpegIptcPayload(old).subarray(14);
  const original = new Uint8Array([...block, ...profile]);
  expect(jpegPhotoshopPayload(original, old)?.subarray(14)).toEqual(original);
  const duplicate = new Uint8Array([...block, ...profile, ...block]);
  const payload = jpegPhotoshopPayload(duplicate, updated)!;
  expect(readJpegIptc(payload)).toEqual(updated);
  expect(payload.subarray(14)).toEqual(new Uint8Array([...jpegIptcPayload(updated).subarray(14), ...profile]));
  expect(jpegPhotoshopPayload(duplicate, undefined)?.subarray(14)).toEqual(profile);
  expect(jpegPhotoshopPayload(block, undefined)).toBeUndefined();
});

it("ignores malformed resources and rejects profiles exceeding the APP13 limit", () => {
  const valid = jpegPhotoshopPayload(profile, undefined)!;
  for (const length of [14, 15, 25, valid.length - 1]) expect(readJpegPhotoshop(valid.subarray(0, length))).toBeUndefined();
  const invalid = valid.slice(); invalid[14] = 0;
  expect(readJpegPhotoshop(invalid)).toBeUndefined();
  expect(() => jpegPhotoshopPayload(new Uint8Array([...profile, ...profile]), new Uint8Array(60000))).toThrow("APP13 segment limit");
});

it.each(["png", "jpeg"] as const)("uses encoder density overrides for Photoshop resolution (%s)", format => {
  const original = new Uint8Array(Buffer.from("3842494d03ed00000000001000480000000100010048000000010001", "hex"));
  const expected = original.slice();
  const view = new DataView(expected.buffer);
  view.setUint32(12, 144 * 65536);
  view.setUint32(20, 144 * 65536);
  const image = { ...raster, resolution: { x: 72, y: 36, unit: "inch" as const }, photoshop: original };
  const bytes = encodeImage(image, { format, density: 144 }).data;
  expect(decodeImage(bytes).photoshop).toEqual(expected);
  expect(image.photoshop).toEqual(new Uint8Array(Buffer.from("3842494d03ed00000000001000480000000100010048000000010001", "hex")));
});

function resolutionJpeg(x = 200, y = 100, unit = 1, length = 16) {
  const block = new Uint8Array(Buffer.from("3842494d03ed00000000001000c80000000100010064000000010001", "hex"));
  const view = new DataView(block.buffer);
  view.setUint32(12, x * 65536);
  view.setUint32(20, y * 65536);
  view.setUint16(16, unit);
  view.setUint32(8, length);
  const payload = new Uint8Array([...new TextEncoder().encode("Photoshop 3.0\0"), ...block]);
  const parts = [jpeg.subarray(0, 2), Uint8Array.of(255, 237, 0, payload.length + 2), payload];
  let at = 2;
  while (jpeg[at + 1] !== 218) {
    const end = at + 2 + (jpeg[at + 2]! << 8 | jpeg[at + 3]!);
    if (jpeg[at + 1]! < 224) parts.push(jpeg.subarray(at, end));
    at = end;
  }
  return new Uint8Array([...parts.flatMap(part => [...part]), ...jpeg.subarray(at)]);
}

it.each([1, 2, 0, 3])("imports Photoshop resolution and display units (%s) in both metadata readers", async unit => {
  const bytes = resolutionJpeg(200.5, 100.25, unit), before = bytes.slice();
  const source = { size: bytes.length, async read(at: number, length: number) { return bytes.slice(at, at + length); } };
  for (const image of [readJpegMetadata(bytes), await readJpegMetadataFromSource(source, new AbortController().signal), decodeImage(bytes)]) {
    expect(image.resolution).toEqual({ x: 200.5 / (unit === 2 ? 2.54 : 1), y: 100.25 / (unit === 2 ? 2.54 : 1), unit: unit === 2 ? "cm" : "inch" });
    expect(image.density).toBe(200.5);
    expect(image.photoshop).toEqual(bytes.slice(20, 48));
  }
  expect(bytes).toEqual(before);
});

it.each([[200, 100, 15], [200, 100, 17]])("ignores invalid Photoshop resolution (%s, %s, %s)", (x, y, length) => {
  const image = readJpegMetadata(resolutionJpeg(x, y, 1, length));
  expect(image.resolution).toBeUndefined();
  expect(image.density).toBe(72);
});

it.each([true, false])("keeps JFIF density ahead of Photoshop regardless of order (%s)", before => {
  const bytes = resolutionJpeg();
  const jfif = Uint8Array.of(255, 224, 0, 16, 74, 70, 73, 70, 0, 1, 1, 1, 0, 150, 0, 75, 0, 0);
  const at = before ? 2 : 48;
  const image = readJpegMetadata(new Uint8Array([...bytes.subarray(0, at), ...jfif, ...bytes.subarray(at)]));
  expect(image.resolution).toEqual({ x: 150, y: 75, unit: "inch" });
  expect(image.density).toBe(150);
});

it.each([[0, 200], [200, 0], [0, 0]])("preserves zero Photoshop axes and known units (%s, %s)", async (x, y) => {
  const bytes = resolutionJpeg(x, y);
  const source = { size: bytes.length, async read(at: number, length: number) { return bytes.slice(at, at + length); } };
  for (const image of [readJpegMetadata(bytes), await readJpegMetadataFromSource(source, new AbortController().signal), decodeImage(bytes)]) {
    expect(image.resolution).toEqual({ x, y, unit: "inch" });
    expect(image.photoshop).toEqual(bytes.slice(20, 48));
  }
});
