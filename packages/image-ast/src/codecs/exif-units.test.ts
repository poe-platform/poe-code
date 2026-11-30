import { expect, it } from "vitest";
import { buildExifApp1Segment, parseExifBuffer } from "./exif.js";

for (const unit of ["inch", "cm"] as const) {
  for (const axes of ["malformed", "missing", "missing-x", "missing-y", "rational"] as const) {
    it(`preserves EXIF ${unit} units with ${axes} resolution axes`, () => {
      const profile = buildExifApp1Segment({ resolution: { x: 150, y: 75, unit } });
      const view = new DataView(profile.buffer, 6);
      for (const [entry, axis] of [[22, "x"], [34, "y"]] as const) {
        if (axes === "malformed") view.setUint16(entry + 2, 4, true);
        if (axes === "missing" || axes === `missing-${axis}`) view.setUint16(entry, 0xffff, true);
      }
      const metadata = parseExifBuffer(profile);
      expect(metadata.orientation).toBe(1);
      if (axes === "rational") {
        expect(metadata.resolution).toEqual({ x: 150, y: 75, unit });
        expect(metadata.density).toBe(unit === "cm" ? 381 : 150);
      } else {
        expect(metadata.resolution).toBeUndefined();
        expect(metadata.magickUnits).toBe(unit);
      }
    });
  }
}

it("does not invent units or resolution for EXIF without density tags", () => {
  const profile = buildExifApp1Segment({ orientation: 6 });
  new DataView(profile.buffer, 6).setUint16(8, 1, true);
  expect(parseExifBuffer(profile)).toEqual({ orientation: 6 });
});
