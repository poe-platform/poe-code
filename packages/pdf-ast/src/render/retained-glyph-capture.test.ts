import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { expect, it } from "vitest";
import type { PdfDisplayList, PdfPaintOperation, PdfPixelStorage } from "../ast.js";
import type { PdfRetainedPage } from "../retained-document.js";
import { renderDisplayListToBitmap } from "./raster.js";
import { renderRetainedPagePixels } from "./retained-page-pixels.js";

it.each([true, false])("captures glyph painting without retaining extraction metadata (text AA=%s)", async antialiasText => {
  const operation: PdfPaintOperation = { kind: "glyph", value: {
    charCode: 65, unicode: "label".repeat(4096), fontName: "unused".repeat(4096),
    bbox: [0, 0, 8, 8], baselineY: 0, advanceWidth: 8, matrix: [1, 0, 0, 1, 0, 0], fontSize: 8,
    color: { r: 1, g: 0, b: 0 }, outline: {
      segments: [{ kind: "rect", x: 1.2, y: 1.3, width: 4.2, height: 4.3 }],
      fillColor: { r: 1, g: 0, b: 0 }, strokeColor: { r: 0, g: 0, b: 1 }, strokeWidth: 0.3
    }, clipRect: [0, 0, 8, 8]
  } };
  const display: PdfDisplayList = { pageIndex: 0, width: 8, height: 8, rotation: 0,
    glyphs: [], paths: [], images: [], annotations: [], operations: [operation] };
  const retained = {
    async attributes() { return { mediaBox: [0, 0, 8, 8], cropBox: [0, 0, 8, 8], rotation: 0 }; },
    async *evaluateSteps() { yield { operation, captured: false }; }
  } as unknown as PdfRetainedPage;
  const bytes = new Uint8Array(8192); let end = 0;
  const imageStorage: PdfPixelStorage = {
    allocate(length) { if (end + length > bytes.length) throw new Error("Raster retained extraction metadata"); const at = end; end += length; return at; },
    async read(at, length) { return bytes.subarray(at, at + length); },
    async write(at, value) { bytes.set(value, at); }
  };
  const fs = createMemoryFuseFileSystem();
  const options = { scale: 1, tileSize: 4, antialiasText, antialiasVector: !antialiasText, thinLineMode: "none" as const };
  try {
    const image = await renderRetainedPagePixels(retained, { fs, directory: "/" }, { ...options, imageStorage });
    const actual = [];
    for await (const chunk of image.pixels) actual.push(...chunk);
    expect(Uint8Array.from(actual)).toEqual(renderDisplayListToBitmap(display, options).data);
    expect(end).toBeLessThan(8192);
  } finally { await fs.destroy(); }
});

it.each(["clip", "image clip", "soft mask", "transfer", "blend", "different blend", "invisible", "fallback"])("preserves glyph %s while capturing raster paints", async feature => {
  const path = { segments: [{ kind: "rect" as const, x: 1.2, y: 1.3, width: 4.2, height: 4.3 }],
    fillColor: { r: 0.7, g: 0.3, b: 0.9 }, fillAlpha: 0.6, strokeWidth: 0 };
  const operation: PdfPaintOperation = { kind: "glyph", value: {
    charCode: 65, unicode: "A", fontName: "Helvetica", bbox: [0, 0, 8, 8], baselineY: 0,
    advanceWidth: 8, matrix: [1, 0, 0, 1, 0, 0], fontSize: 8, color: path.fillColor,
    ...(feature === "fallback" ? {} : { outline: { ...path, ...(feature === "blend" ? { blendMode: "Multiply" } : {}) } }),
    ...(feature === "invisible" ? { renderMode: 3 } : {}),
    ...(feature === "clip" ? { clipPaths: [[{ kind: "rect", x: 2, y: 2, width: 3, height: 3 }]] } : {}),
    ...(feature === "image clip" ? { clipImages: [{ name: "mask", matrix: [4, 0, 0, 4, 2, 2], width: 1, height: 1,
      colorSpace: "DeviceRGB", bitsPerComponent: 8, decodedRgba: Uint8Array.of(0, 0, 0, 128) }] } : {}),
    ...(feature === "soft mask" ? { softMask: { subtype: "Alpha", operations: [{ kind: "path", value: path }], backdrop: { r: 0, g: 0, b: 0 } } } : {}),
    ...(feature === "transfer" ? { transferMaps: Array.from({ length: 3 }, () => Uint8Array.from({ length: 256 }, (_, i) => 255 - i)) } : {}),
    ...(feature === "blend" || feature === "different blend" ? { blendMode: "Multiply" } : {})
  } };
  const display: PdfDisplayList = { pageIndex: 0, width: 8, height: 8, rotation: 0,
    glyphs: [], paths: [], images: [], annotations: [], operations: [operation] };
  const retained = {
    async attributes() { return { mediaBox: [0, 0, 8, 8], cropBox: [0, 0, 8, 8], rotation: 0 }; },
    async *evaluateSteps() { yield { operation, captured: false }; }
  } as unknown as PdfRetainedPage;
  const bytes = new Uint8Array(16384), scratch = new Uint8Array(4096); let end = 0;
  const imageStorage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { scratch.set(bytes.subarray(at, at + length)); return scratch.subarray(0, length); },
    async write(at, value) { bytes.set(value, at); }
  };
  const fs = createMemoryFuseFileSystem();
  try {
    for (const transparent of [false, true]) {
      end = 0;
      const options = { scale: 1, tileSize: 4, transparent };
      const image = await renderRetainedPagePixels(retained, { fs, directory: "/" }, { ...options, imageStorage });
      const actual = [];
      for await (const chunk of image.pixels) actual.push(...chunk);
      expect(Uint8Array.from(actual)).toEqual(renderDisplayListToBitmap(display, options).data);
    }
  } finally { await fs.destroy(); }
});

it.each(["path", "glyph", "invisible", "blank"] as const)("does not stage %s operations that cannot paint", async kind => {
  const path = { segments: [{ kind: "rect" as const, x: 1, y: 1, width: 6, height: 6 }], strokeWidth: 1 };
  const operation: PdfPaintOperation = kind === "path" ? { kind, value: path } : { kind: "glyph", value: {
    charCode: 32, unicode: " ", fontName: "Helvetica", fontSize: 8, bbox: [0, 0, 8, 8],
    baselineY: 0, advanceWidth: 8, matrix: [1, 0, 0, 1, 0, 0], color: { r: 0, g: 0, b: 0 },
    ...(kind === "blank" ? {} : { outline: { ...path, ...(kind === "invisible" ? { fillColor: { r: 1, g: 0, b: 0 } } : {}) } }),
    ...(kind === "invisible" ? { renderMode: 3 } : {})
  } };
  let evaluated = 0;
  const retained = {
    async attributes() { return { mediaBox: [0, 0, 8, 8], cropBox: [0, 0, 8, 8], rotation: 0 }; },
    async *evaluateSteps() { evaluated++; yield { operation, captured: false }; }
  } as unknown as PdfRetainedPage;
  const imageStorage: PdfPixelStorage = {
    allocate() { throw new Error("Retained an operation that cannot paint"); },
    async read() { throw new Error("Read an empty capture"); },
    async write() { throw new Error("Wrote an empty capture"); }
  };
  const fs = createMemoryFuseFileSystem();
  try {
    const image = await renderRetainedPagePixels(retained, { fs, directory: "/" }, { scale: 1, tileSize: 4, imageStorage });
    const pixels = [];
    for await (const chunk of image.pixels) pixels.push(...chunk);
    expect(Uint8Array.from(pixels)).toEqual(new Uint8Array(8 * 8 * 4).fill(255));
    expect(evaluated).toBe(1);
  } finally { await fs.destroy(); }
});

it("preserves compositing effects carried by an unpainted outline", async () => {
  const operations: PdfPaintOperation[] = [
    { kind: "path", value: { segments: [], strokeWidth: 0, blendMode: "Multiply" } },
    { kind: "path", value: { segments: [{ kind: "rect", x: 0, y: 0, width: 8, height: 8 }],
      fillColor: { r: 0.2, g: 0.4, b: 0.6 }, fillAlpha: 0.3, strokeWidth: 0 } }
  ];
  const display: PdfDisplayList = { pageIndex: 0, width: 8, height: 8, rotation: 0,
    glyphs: [], paths: [], images: [], annotations: [], operations };
  const retained = {
    async attributes() { return { mediaBox: [0, 0, 8, 8], cropBox: [0, 0, 8, 8], rotation: 0 }; },
    async *evaluateSteps() { for (const operation of operations) yield { operation, captured: false }; }
  } as unknown as PdfRetainedPage;
  const bytes = new Uint8Array(8192); let end = 0;
  const imageStorage: PdfPixelStorage = {
    allocate(length) { const at = end; end += length; return at; },
    async read(at, length) { return bytes.subarray(at, at + length); },
    async write(at, value) { bytes.set(value, at); }
  };
  const fs = createMemoryFuseFileSystem();
  try {
    const image = await renderRetainedPagePixels(retained, { fs, directory: "/" }, { scale: 1, tileSize: 4, imageStorage });
    const pixels = [];
    for await (const chunk of image.pixels) pixels.push(...chunk);
    expect(Uint8Array.from(pixels)).toEqual(renderDisplayListToBitmap(display, { scale: 1 }).data);
  } finally { await fs.destroy(); }
});
