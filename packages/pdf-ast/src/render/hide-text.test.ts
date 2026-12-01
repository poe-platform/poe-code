import { describe, expect, it } from "vitest";
import { PdfDocument, cosArray, cosDict, cosName, cosNumber, cosStream, dictSet, renderDisplayListToBitmap } from "../index.js";

describe("nontext page backgrounds", () => {
  it("suppresses glyphs inside transparency groups", () => {
    const doc = PdfDocument.create(), page = doc.addPage([40, 40]);
    page.drawText("A", { x: 2, y: 20, size: 12 });
    const list = page.getDisplayList();
    const group = { ...list, operations: [{ kind: "group" as const, value: { operations: list.operations!, alpha: 1, isolated: true } }] };
    expect(renderDisplayListToBitmap(group, { scale: 1 }).data.some(value => value !== 255)).toBe(true);
    expect(renderDisplayListToBitmap(group, { scale: 1, hideText: true }).data.every(value => value === 255)).toBe(true);
  });
  it("preserves text clipping on later nontext paint", () => {
    const doc = PdfDocument.create(), page = doc.addPage([40, 40]);
    page.drawText("A", { x: 2, y: 20, size: 12 });
    page.setRawContentStream("BT /F1 12 Tf 2 20 Td 7 Tr (A) Tj ET 1 0 0 rg 0 0 40 40 re f");
    const list = page.getDisplayList();
    const bitmap = renderDisplayListToBitmap(list, { scale: 1, hideText: true });
    expect(bitmap.data.some((value, index) => index % 4 === 1 && value < 255)).toBe(true);
    expect([...bitmap.data.slice(0, 4)]).toEqual([255, 255, 255, 255]);
  });
});

it("hides Type3 paint while preserving subsequent page graphics", () => {
  const doc = PdfDocument.create(), page = doc.addPage([40, 40]);
  const nums = (...values: number[]) => cosArray(values.map(n => cosNumber(n)));
  dictSet(page.getResourcesDict(), "Font", cosDict({ Blocks: cosDict({
    Type: cosName("Font"), Subtype: cosName("Type3"), FontBBox: nums(0, 0, 100, 100),
    FontMatrix: nums(0.01, 0, 0, 0.01, 0, 0), FirstChar: cosNumber(65), LastChar: cosNumber(65), Widths: nums(100),
    Encoding: cosDict({ Differences: cosArray([cosNumber(65), cosName("A")]) }),
    CharProcs: cosDict({ A: cosStream(new TextEncoder().encode("100 0 d0 0 g 0 0 100 100 re f")) }),
  }) }));
  page.setRawContentStream("BT /Blocks 20 Tf (A) Tj ET 1 0 0 rg 30 0 10 40 re f");
  const list = page.getDisplayList();
  const normal = renderDisplayListToBitmap(list, { scale: 1 });
  const background = renderDisplayListToBitmap(list, { scale: 1, hideText: true });
  const pixel = (data: Uint8Array | Uint8ClampedArray, x: number, y: number) => [...data.slice((y * 40 + x) * 4, (y * 40 + x) * 4 + 4)];
  expect(pixel(normal.data, 10, 30)).toEqual([0, 0, 0, 255]);
  expect(pixel(background.data, 10, 30)).toEqual([255, 255, 255, 255]);
  expect(pixel(background.data, 35, 30)).toEqual([255, 0, 0, 255]);
});
