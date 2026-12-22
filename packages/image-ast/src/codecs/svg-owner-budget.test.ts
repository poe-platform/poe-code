import { expect, test } from "vitest";
import sharp from "../index.js";
import { decodeSvgImage, svgRasterSteps } from "./svg-pdf.js";

const bytes = new TextEncoder().encode('<svg width="128" height="128"><rect width="128" height="128" fill="red"/></svg>');

test("checks the owner between bounded SVG pixel batches", () => {
  const reason = new RangeError("owner declined raster work");
  let calls = 0, pixels = 0;
  const steps = svgRasterSteps(bytes, { checkBudget() { if (++calls === 3) throw reason; } });
  expect(() => { for (const pixel of steps) if (pixel) pixels++; }).toThrow(reason);
  expect(pixels).toBeGreaterThan(0);
  expect(pixels).toBeLessThanOrEqual(2048);
});

test("preserves the owner reason through the image API", async () => {
  const reason = new SyntaxError("owner declined raster work");
  let calls = 0;
  await expect(sharp(bytes, { checkBudget() { if (++calls === 4) throw reason; } }).png().toBuffer()).rejects.toBe(reason);
  expect(calls).toBe(4);
});

test("keeps pixel output unchanged for permissive owners", () => {
  let calls = 0;
  expect(decodeSvgImage(bytes, { checkBudget() { calls++; } })).toEqual(decodeSvgImage(bytes));
  expect(calls).toBeGreaterThan(10);
});

for (const anchor of ["start", "middle", "end"]) test(`checks the owner while normalizing ${anchor}-anchored whitespace`, () => {
  const bytes = new TextEncoder().encode(`<svg width="192" height="64"><text x="96" y="28" text-anchor="${anchor}">${" ".repeat(8192)}A</text></svg>`);
  const reason = new RangeError("owner declined text scan");
  let calls = 0;
  expect(() => decodeSvgImage(bytes, { checkBudget() { if (++calls === 4) throw reason; } })).toThrow(reason);
  expect(calls).toBe(4);
});
