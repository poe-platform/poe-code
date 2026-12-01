import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeTiffImage } from "./codecs/netpbm.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";
import { decodeJpegImage } from "./codecs/jpeg.js";
import fixture from "./fixtures/tiff/ojpeg-hp.json" with { type: "json" };

const input = Buffer.from(fixture.base64, "base64");
const hash = (bytes: Uint8Array) => createHash("sha256").update(bytes).digest("hex");

async function decode(bytes: Uint8Array, mode: "sync" | "storage", limitInputPixels?: number) {
 if (mode === "sync") return decodeTiffImage(bytes);
 const memory = new Uint8Array(1_000_000); let allocated = 0;
 const image = await decodeTiffToStorage({size: bytes.length, async read(at, length) {
  expect(at).toBeGreaterThanOrEqual(0); expect(at + length).toBeLessThanOrEqual(bytes.length);
  expect(length).toBeLessThanOrEqual(4096); return bytes.slice(at, at + length);
 }}, {
  allocate(length) { const at = allocated; allocated += length; expect(allocated).toBeLessThanOrEqual(memory.length); return at; },
  async read(at, length) { expect(length).toBeLessThanOrEqual(4096); return memory.slice(at, at + length); },
  async write(at, data) { expect(data.length).toBeLessThanOrEqual(4096); memory.set(data, at); }
 }, new AbortController().signal, {limitInputPixels});
 return {...image, data: memory.slice(image.position, image.position + image.width * image.height * 4)};
}

for (const mode of ["sync", "storage"] as const) {
 it(`matches every native HP OJPEG pixel through ${mode}`, async () => {
  const bytes = new Uint8Array(input), image = await decode(bytes, mode);
  expect([image.width, image.height, image.density]).toEqual([160, 160, 100]);
  expect(hash(image.data)).toBe(fixture.nativeRgbaSha256);
  expect(hash(bytes)).toBe(fixture.sha256);
 });
 for (const [name, mutate] of [
  ["out-of-bounds interchange", (view: DataView) => setTag(view, 514, input.length)],
  ["missing EOI", (view: DataView) => setTag(view, 514, 4606)],
  ["truncated SOS", (view: DataView) => setTag(view, 514, 598)],
  ["mismatched JPEG width", (view: DataView) => view.setUint16(17, 161)],
  ["mismatched JPEG height", (view: DataView) => view.setUint16(15, 65535)],
  ["partial-image strip", (view: DataView) => setTag(view, 278, 80)],
  ["out-of-bounds strip", (view: DataView) => setTag(view, 273, input.length)]
 ] as const) {
  it(`rejects ${name} through ${mode}`, async () => {
   const bytes = new Uint8Array(input); mutate(new DataView(bytes.buffer));
   await expect(decode(bytes, mode)).rejects.toThrow(/TIFF|JPEG/);
  });
 }
}

function setTag(view: DataView, tag: number, value: number) {
 const ifd = view.getUint32(4);
 for (let i = 0; i < view.getUint16(ifd); i++) {
  const at = ifd + 2 + i * 12;
  if (view.getUint16(at) === tag) {
   if (view.getUint16(at + 2) === 3) view.setUint16(at + 8, value);
   else view.setUint32(at + 8, value);
   return;
  }
 }
 throw new Error(`Missing tag ${tag}`);
}

it("honors the caller pixel limit before allocating TIFF backing", async () => {
 await expect(decode(input, "storage", 160 * 160 - 1)).rejects.toThrow(/pixel limit/);
});
it("requires TIFF chroma replication for the complete interchange JPEG", () => {
 const jpeg = input.subarray(8, 4616);
 expect(hash(decodeJpegImage(jpeg).data)).not.toBe(fixture.nativeRgbaSha256);
 expect(hash(decodeJpegImage(jpeg, {jpegFancyUpsampling: false}).data)).toBe(fixture.nativeRgbaSha256);
});
