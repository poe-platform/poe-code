import { expect, it } from "vitest";
import type { PdfDisplayList, PdfPathSegment, PdfPixelStorage } from "../ast.js";
import { StoredPathWriter } from "../content/stored-path.js";
import { renderDisplayListToBitmap, renderOperationStreamWindow } from "./raster.js";

it("projects resident segments without a generator resume for every input segment", () => {
  const segments: PdfPathSegment[] = [{ kind: "move", x: 1, y: 1 }];
  for (let i = 1; i <= 64; i++) segments.push({ kind: "line", x: 1 + i / 16, y: 1 });
  segments.push({ kind: "line", x: 5, y: 5 }, { kind: "line", x: 1, y: 5 }, { kind: "close" });
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 8,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value: {
      segments, fillColor: { r: 1, g: 0, b: 0 }, strokeWidth: 0
    } }] };
  const prototype = Object.getPrototypeOf(Object.getPrototypeOf((function* () {})()));
  const next = prototype.next;
  let resumes = 0;
  prototype.next = function (...args: unknown[]) { resumes++; return next.apply(this, args); };
  let pixels: Uint8Array;
  try { pixels = renderDisplayListToBitmap(page, { scale: 1 }).data; }
  finally { prototype.next = next; }
  const expected = new Uint8Array(8 * 8 * 4).fill(255);
  for (let y = 3; y < 7; y++) for (let x = 1; x < 5; x++) {
    expected[(y * 8 + x) * 4 + 1] = expected[(y * 8 + x) * 4 + 2] = 0;
  }
  expect(pixels).toEqual(expected);
  // Projection still yields its output edges, but must not relay every input.
  expect(resumes).toBeLessThan(100);
});

it.each(["fill", "stroke"])("preserves %s subpaths across borrowed storage blocks", async paint => {
  const segments: PdfPathSegment[] = [{ kind: "move", x: 1, y: 1 }];
  for (let i = 1; i <= 180; i++) segments.push({ kind: "line", x: 1 + i / 45, y: 1 });
  segments.push({ kind: "line", x: 5, y: 5 }, { kind: "line", x: 1, y: 5 }, { kind: "close" });
  const value = { segments, strokeWidth: 0.5,
    ...(paint === "fill" ? { fillColor: { r: 1, g: 0, b: 0 } } : { strokeColor: { r: 1, g: 0, b: 0 } }) };
  const page: PdfDisplayList = { pageIndex: 0, rotation: 0, annotations: [], width: 8, height: 8,
    paths: [], glyphs: [], images: [], operations: [{ kind: "path", value }] };
  const bytes = new Uint8Array(65536), scratch = new Uint8Array(4096);
  let end = 0;
  const storage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { scratch.set(bytes.subarray(at, at + length)); return scratch.subarray(0, length); },
    async write(at, value) { bytes.set(value, at); }
  };
  const writer = new StoredPathWriter(storage);
  for (const segment of segments) await writer.append(segment);
  const storedSegments = await writer.finish();
  const actual = await renderOperationStreamWindow(page, async function* () {
    yield { kind: "path", value: { ...value, segments: [], storedSegments } };
  }, { x: 0, y: 0, width: 8, height: 8 }, { scale: 1 });
  expect(actual).toEqual(renderDisplayListToBitmap(page, { scale: 1 }));
});
