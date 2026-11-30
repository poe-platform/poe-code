import { expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { decodeTiffImage } from "./codecs/netpbm.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";
import type { ImageByteStorage } from "./codecs/png-storage.js";

function fixture(compression: number, tables: boolean, tiles: boolean) {
  const inks = [[51, 103, 153, 204], [204, 152, 102, 51]];
  const colors = [[41, 30, 20, 255], [41, 82, 122, 255]];
  let shared = new Uint8Array();
  const chunks = inks.map((_, index) => {
    const jpeg = readFileSync(`packages/image-ast/src/fixtures/cmyk-jpeg-tiff/ink-${index}.jpg`);
    if (!tables) return jpeg;
    const headers = [255, 216], pixels = [255, 216];
    for (let at = 2; at < jpeg.length;) {
      const marker = jpeg[at + 1]!;
      if (marker === 218) { pixels.push(...jpeg.subarray(at)); break; }
      const end = at + 2 + (jpeg[at + 2]! << 8) + jpeg[at + 3]!;
      (marker === 219 || marker === 196 ? headers : pixels).push(...jpeg.subarray(at, end));
      at = end;
    }
    shared = Uint8Array.from([...headers, 255, 217]);
    return Uint8Array.from(pixels);
  });
  const width = tiles ? 32 : 16, height = tiles ? 16 : 32;
  const entries = [
    [256, 4, 1, width], [257, 4, 1, height], [258, 3, 1, 8],
    [259, 3, 1, compression], [262, 3, 1, 5], [277, 3, 1, 4], [284, 3, 1, 1],
    ...(tiles ? [[322, 4, 1, 16], [323, 4, 1, 16]] : [[278, 4, 1, 16]]),
    [tiles ? 324 : 273, 4, 2, 0], [tiles ? 325 : 279, 4, 2, 0],
    ...(tables ? [[347, 7, shared.length, 0]] : [])
  ];
  const offsets = 14 + entries.length * 12, counts = offsets + 8, tableStart = counts + 8;
  const dataStart = tableStart + shared.length;
  const bytes = new Uint8Array(dataStart + chunks[0]!.length + chunks[1]!.length);
  const view = new DataView(bytes.buffer);
  bytes.set([73, 73, 42, 0, 8, 0, 0, 0]);
  view.setUint16(8, entries.length, true);
  entries.forEach(([tag, type, count, value], index) => {
    const at = 10 + index * 12;
    view.setUint16(at, tag!, true); view.setUint16(at + 2, type!, true); view.setUint32(at + 4, count!, true);
    const address = tag === 347 ? tableStart : tag === 273 || tag === 324 ? offsets : tag === 279 || tag === 325 ? counts : value!;
    if (type === 3) view.setUint16(at + 8, address, true);
    else view.setUint32(at + 8, address, true);
  });
  bytes.set(shared, tableStart);
  let position = dataStart;
  chunks.forEach((chunk, index) => {
    view.setUint32(offsets + index * 4, position, true);
    view.setUint32(counts + index * 4, chunk.length, true);
    bytes.set(chunk, position); position += chunk.length;
  });
  const component = (i: number) => tiles ? Math.floor((i / 4) % width / 16) : Math.floor(i / 1024);
  return {
    bytes,
    expectedInks: Float64Array.from({ length: 2048 }, (_, i) => inks[component(i)]![i % 4]! / 255),
    expectedPixels: Uint8Array.from({ length: 2048 }, (_, i) => colors[component(i)]![i % 4]!)
  };
}

for (const compression of [6, 7]) for (const tables of [false, true]) for (const tiles of [false, true]) {
  it(`preserves four ink components in consecutive JPEG chunks (compression=${compression}, tables=${tables}, tiles=${tiles})`, async () => {
    const { bytes, expectedInks, expectedPixels } = fixture(compression, tables, tiles);
    const buffered = decodeTiffImage(bytes);
    expect(buffered.data).toEqual(expectedPixels);
    expect(buffered.hueSamples).toEqual(expectedInks);
    const memory = new Uint8Array(2 * 1024 * 1024), borrowed = new Uint8Array(4096);
    let end = 17;
    const storage: ImageByteStorage = {
      allocate(length) { const position = end; end += length; expect(end).toBeLessThan(memory.length); return position; },
      async read(position, length) {
        expect(length).toBeLessThanOrEqual(4096);
        borrowed.fill(189); borrowed.set(memory.subarray(position, position + length));
        return borrowed.subarray(0, length);
      },
      async write(position, data) { expect(data.length).toBeLessThanOrEqual(16384); memory.set(data, position); }
    };
    const retained = await decodeTiffToStorage({ size: bytes.length, async read(at, length) { return bytes.subarray(at, at + length); } }, storage, new AbortController().signal);
    expect(memory.slice(retained.position, retained.position + expectedPixels.length)).toEqual(expectedPixels);
    expect(retained.storedHueSamples).toBeDefined();
    expect(new Float64Array(memory.slice(retained.storedHueSamples!, retained.storedHueSamples! + expectedInks.byteLength).buffer)).toEqual(expectedInks);
  });
}
