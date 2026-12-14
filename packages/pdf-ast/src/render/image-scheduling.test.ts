import { expect, it } from "vitest";
import type { PdfDisplayList, PdfEvaluatedImage } from "../ast.js";
import { renderDisplayListWindowSteps } from "./raster.js";

it("shares the cooperative work budget across consecutive image paints", () => {
  const image: PdfEvaluatedImage = {
    name: "black", width: 1, height: 1, colorSpace: "DeviceRGB", bitsPerComponent: 8,
    matrix: [16, 0, 0, 16, 0, 0], decodedRgba: Uint8Array.of(0, 0, 0, 255)
  };
  const page: PdfDisplayList = {
    width: 16, height: 16, pageIndex: 0, rotation: 0,
    glyphs: [], paths: [], images: [], annotations: [],
    operations: Array.from({ length: 32 }, () => ({ kind: "image", value: image }))
  };
  const steps = renderDisplayListWindowSteps(page, { x: 0, y: 0, width: 16, height: 16 }, { scale: 1 });
  let next = steps.next(), yields = 0;
  while (!next.done) { yields++; next = steps.next(); }
  expect(yields).toBe(2);
  expect(next.value.data).toEqual(Uint8Array.from({ length: 16 * 16 * 4 }, (_, i) => i % 4 === 3 ? 255 : 0));
});
