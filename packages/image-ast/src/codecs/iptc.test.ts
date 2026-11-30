import { expect, it } from "vitest";
import { jpegIptcPayload, readJpegIptc } from "./iptc.js";

it("reads IPTC after another Photoshop resource with a padded name and data", () => {
  const bytes = Uint8Array.from([
    ...new TextEncoder().encode("Photoshop 3.0\0"),
    56, 66, 73, 77, 4, 0, 2, 65, 66, 0, 0, 0, 0, 1, 42, 0,
    56, 66, 73, 77, 4, 4, 0, 0, 0, 0, 0, 7, 28, 2, 80, 0, 2, 65, 66, 0
  ]);
  const iptc = readJpegIptc(bytes);
  expect(iptc).toEqual(Uint8Array.of(28, 2, 80, 0, 2, 65, 66));
  bytes.fill(0);
  expect(iptc).toEqual(Uint8Array.of(28, 2, 80, 0, 2, 65, 66));
});

it("ignores incomplete Photoshop names and resource data without reading beyond APP13", () => {
  const bytes = Uint8Array.from([
    ...new TextEncoder().encode("Photoshop 3.0\0"),
    56, 66, 73, 77, 4, 4, 0, 0, 0, 0, 0, 7, 28, 2, 80, 0, 2, 65, 66, 0
  ]);
  for (let length = 0; length < bytes.length - 1; length++) expect(readJpegIptc(bytes.subarray(0, length))).toBeUndefined();
  bytes[20] = 255;
  expect(readJpegIptc(bytes)).toBeUndefined();
  bytes[20] = 0; bytes[22] = 255;
  expect(readJpegIptc(bytes)).toBeUndefined();
});

it("pads odd IPTC data and rejects profiles exceeding the JPEG segment bound", () => {
  const bytes = Uint8Array.of(28, 2, 80, 0, 2, 65, 66);
  const encoded = jpegIptcPayload(bytes);
  expect(encoded.length).toBe(34);
  expect(new DataView(encoded.buffer).getUint32(22)).toBe(7);
  expect(encoded.subarray(26)).toEqual(Uint8Array.of(...bytes, 0));
  expect(() => jpegIptcPayload(new Uint8Array(65507))).toThrow("IPTC profile exceeds JPEG APP13 segment limit");
});
