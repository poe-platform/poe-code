import { describe, expect, it } from "vitest";
import { PdfDocument } from "./document.js";
import { PdfMemoryBudget } from "./memory-budget.js";
import { encodePng, type RgbaBitmap } from "./render/raster.js";

const bitmap = {
  width: 4, height: 2,
  data: Uint8Array.of(
    255,0,0,0, 255,0,0,64, 255,0,0,128, 255,0,0,255,
    0,255,0,255, 0,255,0,128, 0,255,0,64, 0,255,0,0
  ),
};

function draw(image: RgbaBitmap | "png" | "rgb") {
  const doc = PdfDocument.create();
  const page = doc.addPage([24, 16]);
  page.drawRect({ x: 0, y: 0, width: 24, height: 16, fill: { r: 0, g: 0, b: 1 } });
  page.drawImage(image === "png" ? doc.embedPng(encodePng({ ...bitmap, data: bitmap.data.slice() })) : image === "rgb"
    ? { width: 4, height: 2, data: bitmap.data.filter((_, i) => i % 4 !== 3) } : image,
  { x: 4, y: 4, width: 16, height: 8 });
  return PdfDocument.load(doc.save()).getPage(0).renderToBitmap({ dpi: 72 });
}

function pixel(bitmap: { width: number; data: Uint8Array }, x: number, y: number) {
  return Array.from(bitmap.data.slice((y * bitmap.width + x) * 4, (y * bitmap.width + x) * 4 + 4));
}

describe("raw bitmap drawing", () => {
  it("preserves non-square RGBA samples, alpha and placement through save/load", () => {
    const actual = draw(bitmap);
    expect(actual).toEqual(draw("png"));
    expect(pixel(actual, 1, 1)).toEqual([0, 0, 255, 255]);
    expect(pixel(actual, 6, 6)).toEqual([0, 0, 255, 255]);
    expect(pixel(actual, 10, 6)).toEqual([64, 0, 191, 255]);
    expect(pixel(actual, 14, 6)).toEqual([128, 0, 127, 255]);
    expect(pixel(actual, 18, 6)).toEqual([255, 0, 0, 255]);
    expect(pixel(actual, 6, 10)).toEqual([0, 255, 0, 255]);
    expect(pixel(actual, 18, 10)).toEqual([0, 0, 255, 255]);
  });

  it("preserves RGB and opaque RGBA input", () => {
    const opaque = { ...bitmap, data: bitmap.data.map((value, i) => i % 4 === 3 ? 255 : value) };
    expect(draw(opaque)).toEqual(draw("rgb"));
  });

  it("roundtrips a public transparent bitmap onto a colored page", () => {
    const source = PdfDocument.create().addPage([4, 2]);
    source.drawRect({ x: 2, y: 0, width: 2, height: 2, fill: { r: 1, g: 0, b: 0 } });
    const actual = draw(source.renderToBitmap({ dpi: 72, transparent: true }));
    expect(pixel(actual, 6, 6)).toEqual([0, 0, 255, 255]);
    expect(pixel(actual, 18, 6)).toEqual([255, 0, 0, 255]);
  });

  it.each([64, 600_000, 1_100_000])("releases failed image admissions with %i available bytes", allowance => {
    let remaining = Infinity;
    const budget = new PdfMemoryBudget(Infinity, { reserve(bytes) {
      if (bytes > remaining) throw new Error("host image limit");
      remaining -= bytes;
      return () => { remaining += bytes; };
    } });
    const doc = PdfDocument.create({ memoryBudget: budget });
    const page = doc.addPage([4, 2]);
    const before = budget.liveBytes;
    const objectsBefore = doc.cos.objects.size;
    remaining = allowance;
    expect(() => page.drawImage(bitmap, { x: 0, y: 0 })).toThrow("host image limit");
    expect(budget.liveBytes).toBe(before);
    expect(doc.cos.objects.size).toBe(objectsBefore);
    budget.close();
    expect(budget.liveBytes).toBe(0);
  });

  it("releases successful image admissions when the caller closes its budget", () => {
    const budget = new PdfMemoryBudget();
    const doc = PdfDocument.create({ memoryBudget: budget });
    const page = doc.addPage([4, 2]);
    const before = budget.liveBytes;
    page.drawImage(bitmap, { x: 0, y: 0 });
    expect(budget.liveBytes).toBeGreaterThan(before + bitmap.data.length);
    budget.close();
    expect(budget.liveBytes).toBe(0);
  });
});
