import { describe, expect, it } from "vitest";
import { PdfDocument, renderDisplayListToBitmap } from "../index.js";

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
