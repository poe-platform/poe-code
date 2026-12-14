import { expect, it } from "vitest";
import { retainedStampTransform } from "./retained-stamps.js";

// Native qpdf placement composed with the stamp Form matrix. PDFium renders
// independently confirm these physical sizes for overlay and underlay.
it.each([
  [3, 1, "0.333333 0 0 0.333333 133.333333 86.666667"],
  [1, 2, "2 0 0 2 50 20"],
  [1, 4, "2.5 0 0 2.5 25 0"],
  [3, 3, "1 0 0 1 100 60"],
  [undefined, undefined, "1 0 0 1 100 60"],
] as const)("preserves physical stamp size, shrinking only to fit: target=%s, source=%s", (userUnit, sourceUnit, matrix) => {
  expect(retainedStampTransform(
    { mediaBox: [0, 0, 300, 200], rotation: 0, userUnit },
    { mediaBox: [0, 0, 100, 80], rotation: 0, userUnit: sourceUnit },
  )).toBe(`q\n${matrix} cm\n0 0 100 80 re W n\n`);
});

it.each([
  [0, "1 0 0 1 30 5"],
  [90, "0 -1 1 0 45 150"],
  [180, "-1 0 0 -1 190 135"],
  [270, "0 1 -1 0 175 -10"],
] as const)("retains nonzero-origin placement at source rotation %s with equal units", (rotation, matrix) => {
  expect(retainedStampTransform(
    { mediaBox: [10, 20, 210, 120], rotation: 0, userUnit: 3 },
    { mediaBox: [30, 40, 130, 90], rotation, userUnit: 3 },
  )).toBe(`q\n${matrix} cm\n30 40 100 50 re W n\n`);
});
