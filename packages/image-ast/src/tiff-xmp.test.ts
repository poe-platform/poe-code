import { expect, it } from "vitest";
import { decodeImage, readImageMetadata } from "./codecs/index.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";
import { readImageMetadataFromSource } from "./codecs/metadata-source.js";

const xmp = new TextEncoder().encode("<x/>");
function fixture(big: boolean, little: boolean, type: number, xmp: Uint8Array) {
  const offsetSize = big ? 8 : 4, entrySize = big ? 20 : 12, countSize = big ? 8 : 2, ifd = big ? 16 : 8;
  const data = ifd + countSize + 10 * entrySize + offsetSize, bytes = new Uint8Array(data + 4 + xmp.length), view = new DataView(bytes.buffer);
  const number = (at: number, size: number, value: number) => {
    if (size === 8) view.setBigUint64(at, BigInt(value), little);
    else if (size === 4) view.setUint32(at, value, little);
    else view.setUint16(at, value, little);
  };
  bytes.set(little ? [73, 73] : [77, 77]); number(2, 2, big ? 43 : 42);
  if (big) number(4, 2, 8);
  number(big ? 8 : 4, offsetSize, ifd); number(ifd, countSize, 10);
  const tags = [[256, 1], [257, 1], [258, 8], [259, 1], [262, 2], [273, data], [277, 3], [278, 1], [279, 3]];
  for (const [i, [tag, value]] of tags.entries()) {
    const at = ifd + countSize + i * entrySize;
    number(at, 2, tag!); number(at + 2, 2, 4); number(at + 4, offsetSize, 1); number(at + (big ? 12 : 8), 4, value!);
  }
  const entry = ifd + countSize + 9 * entrySize, start = xmp.length <= offsetSize ? entry + (big ? 12 : 8) : data + 4;
  number(entry, 2, 700); number(entry + 2, 2, type); number(entry + 4, offsetSize, xmp.length);
  if (xmp.length > offsetSize) number(entry + (big ? 12 : 8), offsetSize, start);
  bytes.set(xmp, start);
  bytes.set([31, 63, 127], data);
  return { bytes, entry, number };
}
async function inspect(bytes: Uint8Array) {
  const borrowed = new Uint8Array(4096), memory = new Uint8Array(4096);
  const source = { size: bytes.length, async read(at: number, length: number) {
    expect(length).toBeLessThanOrEqual(4096);
    borrowed.fill(0); borrowed.set(bytes.subarray(at, at + length)); return borrowed.subarray(0, length);
  } };
  let end = 0;
  const storage = { allocate(size: number) { const at = end; end += size; return at; }, async read(at: number, length: number) { return memory.slice(at, at + length); }, async write(at: number, data: Uint8Array) { memory.set(data, at); } };
  const signal = new AbortController().signal, decoded = decodeImage(bytes), stored = await decodeTiffToStorage(source, storage, signal);
  expect(decoded.data).toEqual(Uint8Array.of(31, 63, 127, 255));
  expect(await storage.read(stored.position, 4)).toEqual(decoded.data);
  return [decoded, stored, readImageMetadata(bytes), await readImageMetadataFromSource(source, signal, undefined, storage)];
}
for (const big of [false, true]) for (const little of [false, true]) {
  for (const type of [1, 7]) for (const xmp of [new TextEncoder().encode("<x/>"), new TextEncoder().encode("<xmp>" + " ".repeat(8192) + "</xmp>")]) {
    it(`reads owned XMP bytes (big=${big}, little=${little}, type=${type}, length=${xmp.length})`, async () => {
      const { bytes } = fixture(big, little, type, xmp), images = await inspect(bytes);
      bytes.fill(0);
      for (const image of images) expect(image.xmp).toEqual(xmp);
    });
  }
  for (const invalid of ["absent", "empty", "type", "offset", "truncated", "oversized"]) {
    it(`ignores ${invalid} XMP without affecting pixels (big=${big}, little=${little})`, async () => {
      const { bytes, entry, number } = fixture(big, little, 1, xmp);
      if (invalid === "absent") number(entry, 2, 65000);
      if (invalid === "type") number(entry + 2, 2, 3);
      if (invalid === "empty") number(entry + 4, big ? 8 : 4, 0);
      if (invalid === "oversized") number(entry + 4, big ? 8 : 4, 0xffffffff);
      if (invalid === "truncated" || invalid === "offset") {
        number(entry + 4, big ? 8 : 4, 16);
        number(entry + (big ? 12 : 8), big ? 8 : 4, invalid === "offset" ? 0xffffffff : bytes.length - 8);
      }
      for (const image of await inspect(bytes)) expect(image.xmp).toBeUndefined();
    });
  }
}
