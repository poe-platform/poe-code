import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import type { PdfDisplayList, PdfPathSegment } from "../ast.js";
import { renderDisplayListWindowSteps } from "./raster.js";

// Recorded before changing fill projection. Large origins and fractional windows
// make reassociating the coordinate arithmetic observable in edge coverage.
it.each([[0, 0], [-19.25, 43.5], [2 ** 40, -(2 ** 40)]])("preserves fill coverage at page origin (%s, %s)", (x, y) => {
  const segments: PdfPathSegment[] = [
    { kind: "move", x: x + 1.125, y: y + 2.375 },
    { kind: "line", x: x + 20.875, y: y + 5.125 },
    { kind: "cubic", x1: x + 29.375, y1: y + 25.875, x2: x + 2.625, y2: y + 30.125, x: x + 4.875, y: y + 13.625 },
    { kind: "close" }, { kind: "close" },
    { kind: "line", x: x + 8.125, y: y + 3.875 },
    { kind: "rect", x: x + 9.125, y: y + 10.875, width: -3.75, height: 11.5 },
    { kind: "line", x: x + 16.875, y: y + 10.875 },
    { kind: "move", x: x + 7.125, y: y + 7.875 },
    { kind: "line", x: x + 7.125, y: y + 19.875 },
  ];
  const list: PdfDisplayList = {
    width: 32, height: 32, origin: [x, y], pageIndex: 0, rotation: 0,
    glyphs: [], paths: [], images: [], annotations: [],
    operations: [{ kind: "path", value: {
      segments, strokeWidth: 0, fillColor: { r: 0.2, g: 0.4, b: 0.8 }, fillRule: "evenodd",
      clipPaths: [{ segments: [{ kind: "rect", x: x + 2.375, y: y + 5.125, width: 21.5, height: 19.75 }], fillRule: "nonzero" }],
    } }],
  };
  const steps = renderDisplayListWindowSteps(list, { x: 5, y: 7, width: 48, height: 52 }, { scale: 7 / 3 });
  let next = steps.next();
  while (!next.done) next = steps.next();
  expect(createHash("sha256").update(next.value.data).digest("hex")).toBe("883f2b6a64c2fedfe4593d8905a7118011f1d414a156fcdfd745349c75dd3e1b");
});
