import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { decodeHeifImage } from "./codecs/heif.js";
import { decodeHeifToStorage } from "./codecs/heif-storage.js";
import rows from "./fixtures/heif/depth-rgb.json" with { type: "json" };

// Recorded @imagemagick/magick-wasm 0.0.47, ImageMagick 7.1.2-37 Q8.
// Its HEIC import matches 7.1.2-35; each fixture is a vertical gradient.
for (const depth of [8, 10, 12] as const) {
  it(`decodes exact ${depth}-bit HEIC pixels through buffered and retained storage`, async () => {
    const bytes = readFileSync(new URL(`./fixtures/heif/depth${depth}.heic`, import.meta.url));
    const expected = Uint8Array.from(rows[depth].flatMap(rgb => Array.from({ length: 64 }, () => [...rgb, 255]).flat()));
    const image = decodeHeifImage(bytes);
    expect(image.data).toEqual(expected);
    let backing = new Uint8Array(0);
    const stored = await decodeHeifToStorage({ size: bytes.length, async read(position, length) {
      expect(length).toBeLessThanOrEqual(4096);
      return bytes.slice(position, position + length);
    } }, {
      allocate(length) {
        const position = backing.length, next = new Uint8Array(position + length);
        next.set(backing); backing = next; return position;
      },
      async read(position, length) { return backing.slice(position, position + length); },
      async write(position, data) {
        expect(data.length).toBeLessThanOrEqual(4096);
        backing.set(data, position);
      }
    }, new AbortController().signal);
    expect(backing.slice(stored.position, stored.position + expected.length)).toEqual(expected);
    if (depth === 8) {
      expect(image.data16).toBeUndefined();
      expect(stored.storedData16).toBeUndefined();
    } else {
      expect(image.depth).toBe("ushort");
      // libheif source RGB: 10-bit [130, 259, 387], 12-bit [522, 1037, 1547].
      expect([...image.data16!.slice(0, 4)]).toEqual(depth === 10
        ? [8320, 16576, 24768, 65535] : [8352, 16592, 24752, 65535]);
      expect(stored.storedData16).toBeDefined();
      const retained = new Uint16Array(backing.slice(stored.storedData16!.position).buffer);
      expect(retained).toEqual(image.data16);
      expect([...retained].some((value, index) => index % 4 !== 3 && value % 257 !== 0)).toBe(true);
      expect(Uint8Array.from(retained, value => Math.round(value / 257))).toEqual(expected);
    }
  });
}
