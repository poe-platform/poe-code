import { createHash } from "node:crypto";
import { expect, test, vi } from "vitest";
import { PdfDocument } from "../document.js";
import { renderDisplayListToBitmap } from "./raster.js";
import * as stroke from "./stroke.js";

test("reuses a stroked outline larger than the small-edge cache across scanlines", () => {
  const doc = PdfDocument.create(), page = doc.addPage([80, 80]);
  page.setRawContentStream(`0 0 1 RG 1 w ${Array.from({ length: 20 }, (_, i) => `${i * 3 + 5} 5 m ${i * 3 + 20} 20 ${i * 3 - 5} 40 ${i * 3 + 5} 65 c`).join(" ")} S`);
  const outline = vi.spyOn(stroke, "strokeOutlinePoints");
  try {
    const bitmap = renderDisplayListToBitmap(page.evaluateDisplayList(), { scale: 1 });
    expect(createHash("sha256").update(bitmap.data).digest("hex")).toBe("a0e194c85a942d862bb892767647b2111bc0a378f2a8484791e7bd5719182e2c");
    expect(outline).toHaveBeenCalledTimes(1);
  } finally { outline.mockRestore(); }
});

test("bounds cached geometry and streams outlines exceeding the cache", () => {
  const doc = PdfDocument.create(), page = doc.addPage([2, 2]);
  page.setRawContentStream(`0 0 1 RG 1 w ${Array.from({ length: 100 }, () => "5 5 m 20 20 -5 40 5 65 c").join(" ")} S`);
  const NativeFloat64Array = Float64Array;
  let maximum = 0;
  vi.stubGlobal("Float64Array", new Proxy(NativeFloat64Array, {
    construct(target, args) {
      const array = Reflect.construct(target, args) as Float64Array;
      maximum = Math.max(maximum, array.byteLength);
      expect(array.byteLength).toBeLessThanOrEqual(65536);
      return array;
    },
  }));
  const outline = vi.spyOn(stroke, "strokeOutlinePoints");
  try {
    const bitmap = renderDisplayListToBitmap(page.evaluateDisplayList(), { scale: 1 });
    expect(bitmap.data).toEqual(new Uint8Array(16).fill(255));
    expect(maximum).toBe(65536);
    expect(outline.mock.calls.length).toBeGreaterThan(1);
  } finally { outline.mockRestore(); vi.unstubAllGlobals(); }
});
