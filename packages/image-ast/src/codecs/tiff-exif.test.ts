import { expect, it } from "vitest";
import { tiffExifSteps } from "./tiff-exif.js";

function fixture(little: boolean, big: boolean, type: number) {
  const bytes = new Uint8Array(256), view = new DataView(bytes.buffer);
  const number = (at: number, length: number, value: number) => {
    if (length === 8) view.setBigUint64(at, BigInt(value), little);
    else if (length === 4) view.setUint32(at, value, little);
    else view.setUint16(at, value, little);
  };
  const countSize = big ? 8 : 2, offsetSize = big ? 8 : 4, valueOffset = big ? 12 : 8;
  number(16, countSize, 1); number(16 + countSize, 2, 34665);
  number(18 + countSize, 2, type); number(20 + countSize, offsetSize, 1);
  number(16 + countSize + valueOffset, type === 18 ? 8 : 4, 64);
  number(64, countSize, 1); number(64 + countSize, 2, 36867);
  number(66 + countSize, 2, 2); number(68 + countSize, offsetSize, 20);
  number(64 + countSize + valueOffset, offsetSize, 128);
  bytes.set(new TextEncoder().encode("2026:11:30 12:34:56\0"), 128);
  return { bytes, number, countSize, offsetSize, valueOffset };
}
function extract(bytes: Uint8Array, little: boolean, big: boolean) {
  const steps = tiffExifSteps(bytes.length, 16, little, big), borrowed = new Uint8Array(4096);
  let next = steps.next();
  while (!next.done) {
    const { position, length } = next.value;
    expect(position).toBeGreaterThanOrEqual(0);
    expect(position + length).toBeLessThanOrEqual(bytes.length);
    expect(length).toBeLessThanOrEqual(4096);
    borrowed.fill(0); borrowed.set(bytes.subarray(position, position + length));
    next = steps.next(borrowed.subarray(0, length));
  }
  return next.value;
}
for (const little of [false, true]) for (const big of [false, true]) {
  for (const type of big ? [4, 13, 18] : [4, 13]) {
    it(`relocates owned EXIF payloads (little=${little}, big=${big}, type=${type})`, () => {
      const { bytes } = fixture(little, big, type), profile = extract(bytes, little, big)!;
      bytes.fill(0);
      expect(profile.length).toBeLessThan(100);
      const view = new DataView(profile.buffer), root = view.getUint32(4, little);
      expect(view.getUint16(2, little)).toBe(42);
      expect(view.getUint16(root + 4, little)).toBe(4);
      const child = view.getUint32(root + 10, little), text = view.getUint32(child + 10, little);
      expect(view.getUint16(child + 2, little)).toBe(36867);
      expect(new TextDecoder().decode(profile.subarray(text, text + 20))).toBe("2026:11:30 12:34:56\0");
    });
  }
  for (const invalid of ["pointer", "cycle", "directory", "count", "payload", "length", "type"]) {
    it(`ignores invalid ${invalid} (little=${little}, big=${big})`, () => {
      const { bytes, number, countSize, offsetSize, valueOffset } = fixture(little, big, 4);
      if (invalid === "pointer" || invalid === "cycle") number(16 + countSize + valueOffset, 4, invalid === "cycle" ? 16 : 255);
      if (invalid === "directory") number(64, countSize, 4097);
      if (invalid === "count") number(20 + countSize, offsetSize, 2);
      if (invalid === "payload") number(64 + countSize + valueOffset, offsetSize, 250);
      if (invalid === "length") number(68 + countSize, offsetSize, 0xffffffff);
      if (invalid === "type") number(18 + countSize, 2, 3);
      expect(extract(bytes, little, big)).toBeUndefined();
    });
  }
}

it("bounds profile bytes before requesting a large payload", () => {
  const { bytes, number } = fixture(true, false, 4);
  number(70, 4, 32 * 1024 * 1024);
  const steps = tiffExifSteps(64 * 1024 * 1024, 16, true, false);
  let next = steps.next();
  while (!next.done) {
    expect(next.value.position + next.value.length).toBeLessThan(128);
    next = steps.next(bytes.subarray(next.value.position, next.value.position + next.value.length));
  }
  expect(next.value).toBeUndefined();
});
