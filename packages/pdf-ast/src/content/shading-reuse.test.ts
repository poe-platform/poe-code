import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, cosRef, dictGet, dictSet, type PdfEvaluatedImage } from "../ast.js";
import { PdfDocument } from "../document.js";
import { renderDisplayListToBitmap } from "../render/raster.js";

const numbers = (values: readonly number[]) => cosArray(values.map(value => cosNumber(value)));

function fixture(size: "large" | "small", matrix: readonly number[] = [1, 0, 0, 1, 0, 0], alpha = false) {
  const doc = PdfDocument.load(new Uint8Array(readFileSync(new URL(`../fixtures/shading-pattern/${size}.pdf`, import.meta.url))));
  const pattern = doc.cos.resolve(cosRef(5, 0));
  if (pattern?.kind !== "stream") throw new Error("Expected pattern");
  dictSet(pattern.dict, "Matrix", numbers(matrix));
  if (alpha) {
    const state = doc.cos.resolveDict(cosRef(6, 0))!;
    const mask = doc.cos.resolveDict(dictGet(state, "SMask"))!;
    dictSet(mask, "S", cosName("Alpha"));
  }
  return doc;
}

it.each(["large", "small"] as const)("shares translated %s mask shading pixels without sharing placement", size => {
  const list = fixture(size).getPage(0).evaluateDisplayList();
  const images: PdfEvaluatedImage[] = [];
  for (const operation of list.operations!) for (const child of operation.value.softMask?.operations ?? []) {
    if (child.kind === "image") images.push(child.value);
  }
  expect(images).toHaveLength(4);
  expect(new Set(images.map(image => image.decodedRgba))).toHaveLength(1);
  expect(new Set(images.map(image => image.matrix.join(",")))).toHaveLength(4);
});

// Pixel hashes recorded before reuse, including antialiased mask boundaries.
// PDFium and MuPDF independently render the two BBox controls identically.
it.each([
  ["identity", [1, 0, 0, 1, 0, 0], false, [
    "ff8ce79350ab1b9d68ab983fdf636ee62feab9cda6585334e487dc26e4d3028b",
    "36558f0d6b7369b91ad9b4f3a9be5726eba1c2085c2879768bcee0f72bc11b33",
  ]],
  ["rotated", [0, 1, -1, 0, 32, 0], false, [
    "4342a0a46fac4ea6c56e4ddd716b2e9627df064665535c11b9f19e0d1c9bed0f",
    "c127fdfb5de84bcf065a4c6a00bb4d97c9725bfff95af2ed72089094cd943dd2",
  ]],
  ["sheared", [1, 0.25, 0.5, 1, -4, -2], false, [
    "0da732a71c635db00e028d602f811f9e941b29c69db401691d0dbe0daa006310",
    "427959267b7a1e3b4868c4db18e83d34625d76d0d3d71b591a6c00409c9a526e",
  ]],
  ["scaled", [0.5, 0, 0, 2, 2, -2], false, [
    "78f60b884c7f330b12f8e80b8dc900cd6c2ac82941c21029a9f22b8886e4c9fb",
    "263ecc462af2895b4baecbbea8b1236592e759f0ce5e5a1e4d7bddc32483681e",
  ]],
  ["alpha", [1, 0.25, 0.5, 1, -4, -2], true, [
    "78386bffa0b5d2b0fa0fd69dba0ee40eb5cbc615407a40fa1f7afc18edcd2d14",
    "78386bffa0b5d2b0fa0fd69dba0ee40eb5cbc615407a40fa1f7afc18edcd2d14",
  ]],

] as const)("preserves %s pattern pixels", (ignoredName, matrix, alpha, expected) => {
  const hashes = (["large", "small"] as const).map(size => {
    const bitmap = renderDisplayListToBitmap(fixture(size, matrix, alpha).getPage(0).evaluateDisplayList(), { scale: 1.25 });
    return createHash("sha256").update(bitmap.data).digest("hex");
  });
  expect(hashes).toEqual(expected);
});

it("does not reuse page-position samples across changed transforms, bounds, alpha or resources", () => {
  const doc = fixture("small");
  const page = doc.getPage(0);
  const resources = doc.cos.resolveDict(dictGet(page.pageDict, "Resources"))!;
  const shading = doc.cos.resolveDict(cosRef(8, 0))!;
  const other = doc.cos.allocateObject({ ...shading, entries: [...shading.entries] });
  dictSet(doc.cos.resolveDict(other)!, "Coords", numbers([0, 0, 16, 16]));
  dictSet(resources, "Shading", cosDict({ S: cosRef(8, 0), Other: other }));
  dictSet(resources, "ExtGState", cosDict({ Half: cosDict({ ca: cosNumber(0.5) }) }));
  const paints = ["/S sh", "1 0 0 1 16 0 cm /S sh", "0 1 -1 0 32 0 cm /S sh",
    "2 0 0 1 0 0 cm /S sh", "0 0 16 16 re W n /S sh", "/Half gs /S sh", "/Other sh"];
  page.setRawContentStream(new TextEncoder().encode(paints.map(paint => `q ${paint} Q`).join("\n")));
  const combined = page.evaluateDisplayList().images;
  expect(new Set(combined.map(image => image.decodedRgba))).toHaveLength(paints.length);
  for (const [index, paint] of paints.entries()) {
    page.setRawContentStream(new TextEncoder().encode(paint));
    expect(combined[index]).toEqual(page.evaluateDisplayList().images[0]);
  }
  dictSet(shading, "Coords", numbers([0, 0, 2, 2]));
  page.setRawContentStream(new TextEncoder().encode("/S sh"));
  expect(page.evaluateDisplayList().images[0]!.decodedRgba).not.toEqual(combined[0]!.decodedRgba);
});
