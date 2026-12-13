import { expect, it } from "vitest";
import { PdfDocument } from "../document.js";

it("evaluates solid fills without entering the pattern generator", () => {
  const document = PdfDocument.create(), page = document.addPage([8, 8]);
  page.setRawContentStream("1 0 0 rg " + "0 0 8 8 re f ".repeat(64));
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})())) as Generator;
  const next = prototype.next;
  let resumes = 0;
  prototype.next = function (...args) { resumes++; return next.apply(this, args); };
  let display: ReturnType<typeof page.evaluateDisplayList>;
  try { display = page.evaluateDisplayList(); }
  finally { prototype.next = next; }
  expect(display.paths).toHaveLength(64);
  expect(display.paths.every(path => path.fillColor?.r === 1)).toBe(true);
  // The former route resumes 539 times for 64 solid paths.
  expect(resumes).toBeLessThan(500);
});
