import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "./index.js";
import { readJpegMetadata } from "./jpeg.js";
import { readJpegMetadataFromSource } from "./jpeg-input-storage.js";

// Pillow Tests/images/pil_sample_cmyk.jpg at 9990410f002fe8e8667511e53f7454d71cb8fbda.
// SHA256: 1086f923d60bb5d6c4f2d3f7f56ba5d315d98e6f19ee8c8797dabac630c8ae80.
const jpeg = new Uint8Array(readFileSync(new URL("../fixtures/jpeg-xmp-cmyk.jpg", import.meta.url)));
const packet = jpeg.slice(12556, 18674);
const app1 = jpeg.slice(12523, 18674);
const raster = { width: 1, height: 1, data: Uint8Array.of(255, 0, 0, 255), format: "jpeg", space: "srgb", channels: 3, depth: "uchar", density: 72, hasAlpha: false } as const;

it("reads the complete real XMP packet alongside EXIF", async () => {
  expect(packet.length).toBe(6118);
  expect(createHash("sha256").update(packet).digest("hex")).toBe("329a9342774ef24a47cbaf860a89959ac035a95e978f2dc7b8595a6633f5d04a");
  const source = { size: jpeg.length, async read(position: number, length: number) {
    expect(length).toBeLessThanOrEqual(4096);
    return jpeg.slice(position, position + length);
  } };
  for (const meta of [readJpegMetadata(jpeg), await readJpegMetadataFromSource(source, new AbortController().signal), decodeImage(jpeg)]) {
    expect(meta.xmp).toEqual(packet);
    expect(meta.exif).toEqual(jpeg.slice(12, 2505));
    expect(meta.orientation).toBe(1);
  }
});

it.each([false, true])("decodes XMP in baseline and progressive JPEGs (progressive=%s)", jpegProgressive => {
  const base = encodeImage(raster, { format: "jpeg", jpegProgressive }).data;
  const input = new Uint8Array(Buffer.concat([base.subarray(0, 2), app1, base.subarray(2)]));
  expect(decodeImage(input).xmp).toEqual(packet);
  expect(decodeImage(input).data).toEqual(decodeImage(base).data);
});

it("writes a standard APP1 XMP packet separately from EXIF", () => {
  const exif = jpeg.slice(12, 2505);
  const output = encodeImage({ ...raster, xmp: packet, exif }, { format: "jpeg" }).data;
  expect(Buffer.from(output).indexOf(app1)).toBeGreaterThan(0);
  expect(readJpegMetadata(output).xmp).toEqual(packet);
  expect(readJpegMetadata(output).exif).toBeDefined();
});

it.each(["http://ns.adobe.com/xap/1.0/", "http://ns.adobe.com/xap/1.0/X", "http://ns.adobe.com/xmp/extension/\0"])("ignores nonstandard APP1 namespace %s", namespace => {
  const payload = Buffer.from(namespace);
  const segment = Buffer.concat([Buffer.from([255, 225, 0, payload.length + 2]), payload]);
  const base = encodeImage(raster, { format: "jpeg" }).data;
  const input = new Uint8Array(Buffer.concat([base.subarray(0, 2), segment, base.subarray(2)]));
  expect(readJpegMetadata(input).xmp).toBeUndefined();
  expect(decodeImage(input).data).toEqual(decodeImage(base).data);
});

it("preserves the largest standard XMP packet and rejects oversized packets", () => {
  const xmp = new Uint8Array(65504).fill(32);
  const output = encodeImage({ ...raster, xmp }, { format: "jpeg" }).data;
  expect(readJpegMetadata(output).xmp).toEqual(xmp);
  expect(() => encodeImage({ ...raster, xmp: new Uint8Array(65505) }, { format: "jpeg" })).toThrow("JPEG segment exceeds 65533 bytes");
});
