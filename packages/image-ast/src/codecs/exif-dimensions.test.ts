import { expect, it } from "vitest";
import { buildExifApp1Segment } from "./exif.js";

function profile(little: boolean, type: number) {
  const raw = new Uint8Array(96), view = new DataView(raw.buffer);
  raw.set(little ? [73, 73, 42, 0] : [77, 77, 0, 42]);
  view.setUint32(4, 8, little);
  view.setUint16(8, 3, little); view.setUint16(50, 2, little);
  for (const [entry, tag, value] of [[10, 256, 11], [22, 257, 21], [34, 0x8769, 50], [52, 0xa002, 11], [64, 0xa003, 21]]) {
    const fieldType = tag === 0x8769 ? 4 : type;
    view.setUint16(entry!, tag!, little); view.setUint16(entry! + 2, fieldType, little);
    view.setUint32(entry! + 4, 1, little);
    if (fieldType === 3) view.setUint16(entry! + 8, value!, little);
    else view.setUint32(entry! + 8, value!, little);
  }
  view.setUint32(46, 8, little); // Cyclic next IFD is not followed.
  raw.set([65, 66, 67, 68], 90); // Unrelated payload.
  return raw;
}

for (const little of [true, false]) for (const type of [3, 4]) {
  it(`updates scalar dimensions preserving byte order and other bytes (${little}/${type})`, () => {
    const exif = profile(little, type), original = exif.slice();
    expect(buildExifApp1Segment({ exif }).subarray(6)).toEqual(exif);
    expect(buildExifApp1Segment({ exif, width: 11, height: 21 }).subarray(6)).toEqual(exif);
    const result = buildExifApp1Segment({ exif, width: 21, height: 11 }).subarray(6);
    const expected = exif.slice(), view = new DataView(expected.buffer);
    for (const [entry, value] of [[10, 21], [22, 11], [52, 21], [64, 11]]) {
      if (type === 3) view.setUint16(entry! + 8, value!, little);
      else view.setUint32(entry! + 8, value!, little);
    }
    expect(result).toEqual(expected); expect(exif).toEqual(original);
  });
}

it("promotes SHORT dimensions to LONG without moving entries or offsets", () => {
  const exif = profile(false, 3);
  const result = buildExifApp1Segment({ exif, width: 70000 }).subarray(6), view = new DataView(result.buffer, result.byteOffset);
  for (const entry of [10, 52]) {
    expect(view.getUint16(entry + 2)).toBe(4);
    expect(view.getUint32(entry + 8)).toBe(70000);
  }
  expect(result.length).toBe(exif.length);
});

it.each([0, 4, 8, 95, 0xffffffff])("bounds ExifIFD traversal at offset %s", offset => {
  const exif = profile(true, 4), view = new DataView(exif.buffer);
  view.setUint32(42, offset, true);
  const expected = exif.slice(), output = new DataView(expected.buffer);
  output.setUint32(18, 22, true); output.setUint32(30, 42, true);
  expect(buildExifApp1Segment({ exif, width: 22, height: 42 }).subarray(6)).toEqual(expected);
});

it("ignores truncated directories and non-scalar or unsupported dimensions", () => {
  const exif = profile(true, 4), view = new DataView(exif.buffer);
  view.setUint16(50, 65535, true);
  view.setUint32(14, 2, true); view.setUint16(24, 5, true);
  expect(buildExifApp1Segment({ exif, width: 22, height: 42 }).subarray(6)).toEqual(exif);
});

it("does not synthesize dimension tags in a new profile", () => {
  expect(buildExifApp1Segment({ width: 21, height: 11 })).toEqual(buildExifApp1Segment({}));
});
