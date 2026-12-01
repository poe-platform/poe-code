import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "./index.js";
import { readJpegMetadata } from "./jpeg.js";
import { readJpegMetadataFromSource } from "./jpeg-input-storage.js";

const jpeg = new Uint8Array(readFileSync(new URL("../fixtures/jpeg-flir.jpg", import.meta.url)));
const profile = jpeg.slice(3190, 7089);

it("reads owned FLIR bytes with bounded storage reads", async () => {
  const source = { size: jpeg.length, async read(at: number, length: number) {
    expect(length).toBeLessThanOrEqual(4096);
    return jpeg.slice(at, at + length);
  } };
  for (const metadata of [readJpegMetadata(jpeg), await readJpegMetadataFromSource(source, new AbortController().signal)]) {
    expect(metadata.app1).toEqual(profile);
    expect(metadata.app1?.buffer).not.toBe(jpeg.buffer);
  }
});

it.each([false, true])("preserves APP1 and white pixels in JPEG (progressive=%s) and PNG", jpegProgressive => {
  const image = decodeImage(jpeg);
  for (const format of ["jpeg", "png"] as const) {
    const encoded = encodeImage(image, { format, jpegProgressive }).data;
    const decoded = decodeImage(encoded);
    expect(decoded.app1).toEqual(profile);
    expect(decoded.data).toEqual(image.data);
  }
});

it("rejects APP1 profiles too large for a JPEG segment", () => {
  expect(() => encodeImage({ ...decodeImage(jpeg), app1: new Uint8Array(65534) }, { format: "jpeg" }))
    .toThrow("APP1 profile exceeds JPEG segment limit");
});
