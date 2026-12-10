import { mkdirFusePath, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { cosArray, cosDict, cosName, cosNumber, dictDelete, dictSet } from "../ast.js";
import { PdfDocument } from "../document.js";

const numbers = (values: number[]) => cosArray(values.map(value => cosNumber(value)));
function fixture(endings = ["None", "None"], flags = 0, points = [30, 50, 80, 50]) {
  const doc = PdfDocument.create(), page = doc.addPage([110, 100]);
  const annotation = cosDict({ Subtype: cosName("Line"), Rect: numbers([10, 20, 100, 80]),
    L: numbers(points), LE: cosArray(endings.map(value => cosName(value))), C: numbers([1, 0, 0]),
    Border: numbers([0, 0, 2]), F: cosNumber(flags) });
  dictSet(page.pageDict, "Annots", cosArray([doc.cos.allocateObject(annotation)]));
  return { doc, page, annotation };
}
const pixels = (endings: string[]) => fixture(endings).page.renderToBitmap({ scale: 2 }).data;

it.each([["Circle", "ClosedArrow"], ["Square", "OpenArrow"], ["Diamond", "Butt"], ["ROpenArrow", "RClosedArrow"], ["Slash", "None"]])("renders %s and %s outside the bare line", (start, end) => {
  const bitmap = fixture([start, end]).page.renderToBitmap({ scale: 2 });
  expect(bitmap.data.some((value, index) => index % 4 === 1 && value < 128 && Math.abs(Math.floor(index / 4 / bitmap.width) - 100) > 3)).toBe(true);
});

it("preserves bare lines and treats omitted endings as None", () => {
  const { page, annotation } = fixture();
  dictDelete(annotation, "LE");
  expect(page.renderToBitmap({ scale: 2 }).data).toEqual(pixels(["None", "None"]));
});

it.each([2, 32])("preserves visibility flag %s", flags => {
  expect(fixture(["Circle", "ClosedArrow"], flags).page.renderToBitmap().data.every(v => v === 255)).toBe(true);
});
it("preserves hideAnnotations and supplied appearances", () => {
  const { doc, page, annotation } = fixture(["Circle", "ClosedArrow"]);
  expect(page.renderToBitmap({ hideAnnotations: true }).data.every(v => v === 255)).toBe(true);
  const appearance = doc.cos.allocateObject({ kind: "stream", dict: cosDict({ Type: cosName("XObject"), Subtype: cosName("Form"), BBox: numbers([10, 20, 100, 80]) }), rawBytes: new TextEncoder().encode("0 0 1 rg 40 40 10 10 re f") });
  dictSet(annotation, "AP", cosDict({ N: appearance }));
  const rendered = page.renderToBitmap().data;
  dictSet(annotation, "LE", cosArray([cosName("None"), cosName("None")]));
  expect(page.renderToBitmap().data).toEqual(rendered);
});

it.each([[30, 50, 80, 50], [50, 30, 50, 80], [30, 30, 80, 80], [80, 80, 30, 30]])("orients both arrowheads along %j", (...points) => {
  const { page } = fixture(["OpenArrow", "ClosedArrow"], 0, points);
  const reference = PdfDocument.create().addPage([110, 100]);
  const [x, y, endX, endY] = points as [number, number, number, number];
  const length = Math.hypot(endX-x, endY-y), a = (endX-x)/length, b = (endY-y)/length;
  reference.setRawContentStream(`1 0 0 RG 2 w ${x} ${y} m ${endX - a * 12} ${endY - b * 12} l S
    q ${a} ${b} ${-b} ${a} ${x} ${y} cm 12 -6 m 0 0 l 12 6 l S Q
    q ${-a} ${-b} ${b} ${-a} ${endX} ${endY} cm 12 -6 m 0 0 l 12 6 l h S Q`);
  expect(page.renderToBitmap({scale: 2}).data).toEqual(reference.renderToBitmap({scale: 2}).data);
});

it("fills closed endings with IC while preserving stroke color and width", () => {
  const { page, annotation } = fixture(["Square", "ClosedArrow"]);
  dictSet(annotation, "IC", numbers([0, 1, 0]));
  const bitmap = page.renderToBitmap({scale: 2});
  const pixel = (x: number, y: number) => [...bitmap.data.slice((y*bitmap.width+x)*4,(y*bitmap.width+x)*4+3)];
  expect(pixel(60,100)).toEqual([0,255,0]);
  expect(pixel(100,100)).toEqual([255,0,0]);
  expect(pixel(100,104)).toEqual([255,255,255]);
});

it("renders indirect endings through retained storage without changing the input", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { PagedStorage } = await import("@poe-code/safe-fs/storage");
  const { PdfFileSource } = await import("../source.js");
  const { PdfRetainedDocument } = await import("../retained-document.js");
  const { renderRetainedPagePixels } = await import("./retained-page-pixels.js");
  const { doc, page, annotation } = fixture();
  dictSet(annotation, "LE", doc.cos.allocateObject(cosArray([doc.cos.allocateObject(cosName("Circle")), doc.cos.allocateObject(cosName("ClosedArrow"))])));
  const bytes = doc.save(), fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/scratch"); await writeFuseFile(fs, "/input.pdf", bytes);
  const storage = { fs: fs, directory: "/scratch" }, source = await PdfFileSource.open(fs, "/input.pdf");
  const backing = new PagedStorage({ fs: fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
  const retained = await PdfRetainedDocument.open(source, storage, {valueArrays: {arrayStorage: backing, storedArrayKeys: ["Annots", "LE", "L", "Border", "C"]}});
  try {
    for await (const retainedPage of retained.pages()) {
      const result = await renderRetainedPagePixels(retainedPage, storage, {scale: 2, tileSize: 64, imageStorage: backing});
      const chunks = [];
      for await (const chunk of result.pixels) chunks.push(chunk);
      expect(Buffer.concat(chunks)).toEqual(Buffer.from(page.renderToBitmap({scale: 2}).data));
    }
    expect(await readFuseFile(fs, "/input.pdf")).toEqual(bytes);
  } finally { await retained.close(); await source.close(); await backing.close(); }
  expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});


it("does not clip endpoints to a tight annotation rectangle", () => {
  const { page, annotation } = fixture(["Circle", "RClosedArrow"]);
  const expected = page.renderToBitmap({scale: 2}).data;
  dictSet(annotation, "Rect", numbers([30, 49, 80, 51]));
  expect(page.renderToBitmap({scale: 2}).data).toEqual(expected);
});

it("renders coincident endpoints without invalid geometry", () => {
  const { page } = fixture(["Circle", "ClosedArrow"], 0, [50, 50, 50, 50]);
  expect(page.renderToBitmap().data.some(v => v < 255)).toBe(true);
});

it.each(["Circle", "Square", "Diamond", "ClosedArrow"])("keeps the shaft out of transparent %s interiors", ending => {
  const { page } = fixture([ending, ending]);
  page.setRawContentStream("0 1 1 rg 0 0 110 100 re f");
  const bitmap = page.renderToBitmap({scale: 2});
  const pixel = (x: number, y: number) => [...bitmap.data.slice((y*bitmap.width+x)*4,(y*bitmap.width+x)*4+3)];
  expect(pixel(ending === "ClosedArrow" ? 72 : 66,100)).toEqual([0,255,255]);
  expect(pixel(ending === "ClosedArrow" ? 147 : 153,100)).toEqual([0,255,255]);
  expect(pixel(110,100)).toEqual([255,0,0]);
});

it("omits the shaft when closed endings overlap on a short line", () => {
  const { page } = fixture(["ClosedArrow", "ClosedArrow"], 0, [50, 50, 58, 50]);
  const reference = PdfDocument.create().addPage([110, 100]);
  reference.setRawContentStream("1 0 0 RG 2 w 62 44 m 50 50 l 62 56 l h S 46 56 m 58 50 l 46 44 l h S");
  expect(page.renderToBitmap({scale: 2}).data).toEqual(reference.renderToBitmap({scale: 2}).data);
});
