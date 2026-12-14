import { expect, it, vi } from "vitest";
import type { PdfDisplayList } from "../ast.js";
import { renderDisplayListToBitmap } from "./raster.js";

it("does not order expired band endpoints", () => {
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 16, height: 128,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments: [{ kind: "rect", x: 2, y: 0, width: 12, height: 64 },
        { kind: "rect", x: 2, y: 64, width: 12, height: 64 }],
      strokeWidth: 0, fillColor: { r: 0, g: 0, b: 0 }
    } }] };
  const min = vi.spyOn(Math, "min"), max = vi.spyOn(Math, "max");
  let pixels: Uint8Array, endpointCalls: number;
  try {
    pixels = renderDisplayListToBitmap(page, { scale: 1 }).data;
    endpointCalls = [...min.mock.calls, ...max.mock.calls].filter(args =>
      args.length === 2 && ((args[0] === 0 && args[1] === 64) || (args[0] === 64 && args[1] === 0))).length;
  } finally { min.mockRestore(); max.mockRestore(); }
  expect(pixels).toEqual(Uint8Array.from({ length: 16 * 128 * 4 }, (_, i) =>
    i % 4 === 3 || (i / 4 % 16 | 0) < 2 || (i / 4 % 16 | 0) >= 14 ? 255 : 0));
  expect(endpointCalls).toBe(2);
});
