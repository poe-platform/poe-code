import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "./codecs/index.js";
import { applyExifOrientation } from "./ops/transform.js";
import fixture from "./fixtures/tiff-page-orientation.json";

// Independently authored, uncompressed RGB8 TIFF with three distinct directories.
const input = Buffer.from(fixture.input, "hex");
const pages = fixture.pages.map((_, page) => decodeImage(input, { page }));

// Read the actual directory entries: absent Orientation must not pass as TopLeft.
function directories(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[0] === 73, big = view.getUint16(2, little) === 43;
  const size = big ? 8 : 4, countSize = big ? 8 : 2, entrySize = big ? 20 : 12;
  const number = (at: number, length: number): number => length === 8 ? Number(view.getBigUint64(at, little)) : length === 4 ? view.getUint32(at, little) : view.getUint16(at, little);
  const result = [];
  for (let offset = number(big ? 8 : 4, size); offset !== 0;) {
    expect(result.length).toBeLessThan(4);
    const count = number(offset, countSize), tags = new Map<number, number>();
    for (let index = 0; index < count; index++) {
      const at = offset + countSize + index * entrySize;
      const tag = number(at, 2), type = number(at + 2, 2), value = at + (big ? 12 : 8);
      if ([256, 257, 274, 296].includes(tag)) tags.set(tag, number(value, type === 3 ? 2 : 4));
      if (tag === 282 || tag === 283) {
        const position = big ? value : number(value, size);
        tags.set(tag, number(position, 4) / number(position + 4, 4));
      }
    }
    result.push(tags);
    offset = number(offset + countSize + count * entrySize, size);
  }
  return result;
}

for (const tiffBig of [false, true]) for (const tiffEndian of ["lsb", "msb"] as const) {
  it.each([{ indices: [0, 1, 2] }, { indices: [2, 1, 0] }, { indices: [2, 0, 2] }, { indices: [1] }])(`preserves each page's orientation, pixels and resolution (${tiffBig}, ${tiffEndian}, $indices)`, ({ indices }) => {
    const selected = indices.map(index => pages[index]!);
    const { data } = encodeImage({ ...selected[0]!, tiffPages: selected }, { format: "tiff", tiffBig, tiffEndian });
    const tags = directories(data);
    expect(tags).toHaveLength(indices.length);
    for (const [page, index] of indices.entries()) {
      const expected = fixture.pages[index]!;
      expect([256, 257, 274, 282, 283, 296].map(tag => tags[page]!.get(tag))).toEqual([
        expected.width, expected.height, expected.orientation, expected.resolutionX, expected.resolutionY, expected.unit
      ]);
      const decoded = decodeImage(data, { page });
      expect(Buffer.from(decoded.data.filter((_, i) => i % 4 !== 3)).toString("hex")).toBe(expected.rgb);
    }
  });
}

it("keeps explicit orientation overrides, page defaults and auto-orient behavior", () => {
  const selected = [pages[1]!, { ...pages[2]!, orientation: undefined }];
  for (const orientation of [undefined, 0, 3]) {
    const { data } = encodeImage({ ...selected[0]!, tiffPages: selected }, { format: "tiff", orientation });
    expect(directories(data).map(tags => tags.get(274))).toEqual(orientation === undefined ? [6, 1] : [orientation, orientation]);
  }
  expect(directories(encodeImage(pages[1]!, { format: "tiff" }).data)[0]!.get(274)).toBe(6);
  const oriented = pages.map(page => applyExifOrientation(page));
  const { data } = encodeImage({ ...oriented[0]!, tiffPages: oriented }, { format: "tiff" });
  expect(directories(data).map(tags => tags.get(274))).toEqual([1, 1, 1]);
  expect(directories(data).map(tags => [tags.get(256), tags.get(257)])).toEqual([[2, 3], [2, 3], [2, 2]]);
  for (const [page, expected] of oriented.entries()) expect(decodeImage(data, { page }).data).toEqual(expected.data);
});
