import { expect, it } from "vitest";
import { decodeImage, encodeImage } from "../index.js";
import fixtures from "./fits-depth.json";

// ImageMagick 7.1.2-35 Q16-HDRI: semantic cards and bottom-up planes,
// excluding timestamps and other descriptive header cards.
function checkFits(bytes: Uint8Array, fixture: typeof fixtures[number]): void {
  const cards: Record<string, string | number> = {};
  for (let offset = 0; offset < 2880; offset += 80) {
    const card = new TextDecoder().decode(bytes.subarray(offset, offset + 80));
    if (card.trim() === "END") {
      expect(bytes.subarray(offset + 80, 2880).every(byte => byte === 32)).toBe(true);
      break;
    }
    const key = card.slice(0, 8).trim();
    const value = card.slice(10).split("/")[0]!.trim();
    cards[key] = key === "SIMPLE" ? value : Number(value);
  }
  expect(cards).toMatchObject({ SIMPLE: "T", ...fixture.cards });
  const raster = Buffer.from(fixture.raster, "hex");
  expect(Buffer.from(bytes.subarray(2880, 2880 + raster.length))).toEqual(raster);
  expect(bytes).toHaveLength(5760);
  expect(bytes.subarray(2880 + raster.length).every(byte => byte === 0)).toBe(true);
}

for (const fixture of fixtures) {
  it(`matches recorded FITS depth ${fixture.name}`, () => {
    const image = decodeImage(Buffer.from(fixture.input, "hex"));
    const encoded = encodeImage(image, { format: "fits", ...(fixture.depth === null ? {} : { netpbmDepth: fixture.depth }) });
    checkFits(encoded.data, fixture);
  });
}
