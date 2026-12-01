import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeImage } from "./codecs/index.js";
import { encodeTiffImage, decodeTiffImage } from "./codecs/netpbm.js";
import { readJpegIptc } from "./codecs/iptc.js";
import { encodeTiffFromStorage } from "./codecs/tiff-storage.js";
import { createTiffLayout } from "./codecs/tiff-layout.js";

const input = decodeImage(new Uint8Array(readFileSync(new URL("./fixtures/tiff/profiles.jpg", import.meta.url))));

function tags(bytes: Uint8Array) {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const little = bytes[0] === 73, big = view.getUint16(2, little) === 43;
  const number = (at: number, size: number) => size === 8 ? Number(view.getBigUint64(at, little)) : size === 4 ? view.getUint32(at, little) : view.getUint16(at, little);
  const size = big ? 8 : 4, directory = number(big ? 8 : 4, size);
  const result = new Map<number, Uint8Array>();
  for (let i = 0; i < number(directory, big ? 8 : 2); i++) {
    const at = directory + (big ? 8 : 2) + i * (big ? 20 : 12), tag = number(at, 2);
    if (![700, 33723, 34377, 34675].includes(tag)) continue;
    const count = number(at + 4, size), value = at + (big ? 12 : 8);
    const start = count <= size ? value : number(value, size);
    expect(start + count).toBeLessThanOrEqual(bytes.length);
    result.set(tag, bytes.slice(start, start + count));
  }
  return result;
}

for (const tiffBig of [false, true]) for (const tiffEndian of ["lsb", "msb"] as const) {
  it(`preserves exact descriptive profiles and pixels (${tiffBig}, ${tiffEndian})`, () => {
    const bytes = encodeTiffImage(input, { tiffBig, tiffEndian });
    expect(tags(bytes).get(700)).toEqual(input.xmp);
    expect(tags(bytes).get(33723)).toEqual(input.iptc);
    expect(tags(bytes).get(34377)).toEqual(input.photoshop);
    expect(decodeTiffImage(bytes).data).toEqual(input.data);
    for (const length of [3, 6, 9]) {
      const xmp = Uint8Array.from({ length }, (_, i) => i + 1);
      expect(tags(encodeTiffImage({ ...input, xmp }, { tiffBig, tiffEndian })).get(700)).toEqual(xmp);
    }
  });
}

for (const tiffBig of [false, true]) for (const tiffEndian of ["lsb", "msb"] as const) {
  it(`keeps storage and buffered multipage output identical (${tiffBig}, ${tiffEndian})`, async () => {
    const pages = [input, { ...input, xmp: Uint8Array.of(1, 2, 3), iptc: undefined, photoshop: undefined }];
    const storedPages = pages.map(page => ({ ...page, position: 0 }));
    const storage = {
      allocate() { throw new Error("Unexpected allocation"); },
      async write() { throw new Error("Unexpected write"); },
      async read(at: number, length: number) { return input.data.slice(at, at + length); }
    };
    const options = { tiffBig, tiffEndian };
    const chunks = [];
    for await (const chunk of encodeTiffFromStorage({ ...storedPages[0]!, storedTiffPages: { length: pages.length, async at(index) { return storedPages[index]!; } } }, storage, new AbortController().signal, options)) chunks.push(chunk);
    const buffered = encodeTiffImage({ ...input, tiffPages: pages }, options);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(buffered));
    expect(decodeTiffImage(buffered, 1).xmp).toEqual(pages[1]!.xmp);
    expect(decodeTiffImage(buffered, 1).iptc).toBeUndefined();
  });
}

it("bounds descriptive profile output and includes it in offset validation", () => {
  for (const key of ["xmp", "iptc", "photoshop"] as const) {
    expect(() => createTiffLayout({ ...input, [key]: new Uint8Array(16 * 1024 * 1024 + 1) })).toThrow("16 MiB");
  }
  expect(() => createTiffLayout(input, {}, 0xffffffff - input.width * input.height * 3 - 512)).toThrow("classic TIFF offsets");
});

it("keeps edited standalone and Photoshop IPTC consistent", () => {
  const iptc = Uint8Array.of(0x1c, 2, 120, 0, 3, 65, 66, 67);
  const output = tags(encodeTiffImage({ ...input, iptc }));
  expect(output.get(33723)).toEqual(iptc);
  const payload = new Uint8Array(14 + output.get(34377)!.length);
  payload.set(new TextEncoder().encode("Photoshop 3.0\0"));
  payload.set(output.get(34377)!, 14);
  expect(readJpegIptc(payload)).toEqual(iptc);
});
