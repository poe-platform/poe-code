import { expect, it } from "vitest";
import { encodeTiffImage } from "./codecs/netpbm.js";
import { encodeTiffFromStorage } from "./codecs/tiff-storage.js";

const data = Uint8Array.from({ length: 4 * 3 * 4 }, (_, i) => i % 4 === 3 ? 255 : i * 5);
const input = { width: 4, height: 3, channels: 3 as const, hasAlpha: false, space: "srgb" as const, format: "raw", depth: "uchar" as const, density: 72, data };

for (const tiffBig of [false, true]) for (const tiffEndian of ["lsb", "msb"] as const) {
  it(`writes independent PageName and ImageDescription on every page (${tiffBig}, ${tiffEndian})`, async () => {
    // Recorded ImageMagick 7.1.2-38 behavior: ASCII tag 285 includes the NUL.
    // Seven characters also exercises BigTIFF's larger inline value field.
    const labels = ["abc", "1234567", "Page name example", undefined];
    const pages = labels.map(label => ({ ...input, properties: { comment: "Description example", ...(label === undefined ? {} : { label }) } }));
    const options = { tiffBig, tiffEndian, tiffRowsPerStrip: 1 };
    const bytes = encodeTiffImage({ ...pages[0]!, tiffPages: pages }, options);
    const storedPages = pages.map(page => ({ ...page, position: 0 }));
    const storage = {
      allocate() { throw new Error("Unexpected allocation"); },
      async write() { throw new Error("Unexpected write"); },
      async read(at: number, length: number) { return data.slice(at, at + length); }
    };
    const chunks = [];
    for await (const chunk of encodeTiffFromStorage({ ...storedPages[0]!, storedTiffPages: { length: pages.length, async at(index) { return storedPages[index]!; } } }, storage, new AbortController().signal, options)) chunks.push(chunk);
    expect(Buffer.concat(chunks)).toEqual(Buffer.from(bytes));

    const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
    const little = tiffEndian === "lsb", offsetBytes = tiffBig ? 8 : 4, countBytes = tiffBig ? 8 : 2, entryBytes = tiffBig ? 20 : 12;
    const offsetAt = (at: number) => tiffBig ? Number(view.getBigUint64(at, little)) : view.getUint32(at, little);
    let offset = offsetAt(tiffBig ? 8 : 4);
    for (const label of labels) {
      expect(offset % (tiffBig ? 8 : 2)).toBe(0);
      const count = tiffBig ? offsetAt(offset) : view.getUint16(offset, little);
      expect(count).toBe(label === undefined ? 13 : 14);
      const tags = new Map<number, number>();
      for (let index = 0; index < count; index++) {
        const at = offset + countBytes + index * entryBytes;
        tags.set(view.getUint16(at, little), at);
      }
      expect(tags.size).toBe(count);
      for (const [tag, text] of [[270, "Description example"], [285, label]] as const) {
        const at = tags.get(tag);
        if (text === undefined) {
          expect(at).toBeUndefined();
          continue;
        }
        expect(at, `missing TIFF tag ${tag}`).toBeDefined();
        expect(view.getUint16(at! + 2, little)).toBe(2);
        const length = offsetAt(at! + 4), valueAt = at! + (tiffBig ? 12 : 8);
        expect(length).toBe(text.length + 1);
        const start = length <= offsetBytes ? valueAt : offsetAt(valueAt);
        if (length > offsetBytes) expect(start % (tiffBig ? 8 : 2)).toBe(0);
        expect(bytes.slice(start, start + length)).toEqual(new TextEncoder().encode(text + "\0"));
      }
      const stripOffsets = offsetAt(tags.get(273)! + (tiffBig ? 12 : 8));
      const stripSizes = offsetAt(tags.get(279)! + (tiffBig ? 12 : 8));
      const pixels = Array.from({ length: 3 }, (_, strip) => {
        const start = offsetAt(stripOffsets + strip * offsetBytes);
        const length = offsetAt(stripSizes + strip * offsetBytes);
        expect(length).toBe(12);
        return [...bytes.slice(start, start + length)];
      }).flat();
      expect(pixels).toEqual([...data].filter((_, i) => i % 4 !== 3));
      offset = offsetAt(offset + countBytes + count * entryBytes);
    }
    expect(offset).toBe(0);
  });
}
