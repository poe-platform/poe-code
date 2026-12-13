import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";

it("decodes resident text without an intermediate generator per glyph", () => {
  const document = PdfDocument.create(), page = document.addPage();
  page.drawText("A".repeat(256), { x: 10, y: 100, size: 10 });
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next;
  let resumes = 0;
  prototype.next = function (...args) { resumes++; return next.apply(this, args); };
  let display: ReturnType<typeof page.evaluateDisplayList>;
  try { display = page.evaluateDisplayList(); }
  finally { prototype.next = next; }
  expect(display.glyphs).toHaveLength(256);
  expect(display.glyphs.every(glyph => glyph.unicode === "A" && Math.abs(glyph.advanceWidth - 6.67) < 1e-10)).toBe(true);
  expect(resumes).toBeLessThan(4200);
});
