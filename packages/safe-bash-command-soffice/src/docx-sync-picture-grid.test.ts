import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {PdfDocument, encodeJpeg} from "@poe-code/pdf-ast";
import {decodeJpegImage, decodePngImage} from "@poe-code/image-ast";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync} from "./index.js";

// Recorded with @matbee/libreoffice-converter 2.7.2 WASM.
const cases = [
  {file: "table-picture.docx", text: "Image tableBESIDE IMAGE", right: "B", x: 306.1, baseline: 684.7, pictures: 1, imageX: 99.05, imageY: 659.05},
  {file: "docx-sync-picture-grid/font12-zero.docx", text: "Left0Right0After", right: "R", x: 132, baseline: 725.75, pictures: 1, imageX: 59.9, imageY: 701.05},
  {file: "docx-sync-picture-grid/font12-none.docx", text: "Left0Right0After", right: "R", x: 132, baseline: 725.75, pictures: 0}
];
for (const reference of cases) for (const route of ["sync", "async"] as const)
it(`keeps picture-table columns in ${route}: ${reference.file}`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${reference.file}`, import.meta.url)));
  const original = input.slice(), files = new Map([["/doc.docx", input]]);
  const args = ["--headless", "--convert-to", "pdf", "/doc.docx"];
  const result = await (route === "sync" ? runSofficeCliSync : runSofficeCli)(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual(files.get("/doc.docx"), original);
  const pdf = PdfDocument.load(files.get("/doc.pdf")!);
  assert.equal(pdf.pageCount, 1);
  const display = pdf.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), reference.text);
  const right = display.glyphs.find(glyph => glyph.unicode === reference.right)!;
  assert.equal(right.matrix[4], reference.x);
  assert.equal(right.baselineY, reference.baseline);
  assert.equal(display.images.length, reference.pictures);
  for (const image of display.images) {
    if (route === "sync") {
      assert.equal(image.matrix[4], reference.imageX);
      assert.ok(Math.abs(image.matrix[5] - reference.imageY!) <= 0.051);
    }
    assert.equal(image.width, 40); assert.equal(image.height, 40);
    assert.equal(image.matrix[0], 36); assert.equal(image.matrix[3], 36);
    assert.ok(image.matrix[4] + 36 < right.matrix[4]);
    assert.ok(right.baselineY >= image.matrix[5] && right.baselineY <= image.matrix[5] + 36);
    const media = [...readZipArchiveEntries(input)].find(([name]) => name.startsWith("word/media/"))![1];
    assert.deepEqual(image.decodedRgba, decodePngImage(media).data);
  }
});

for (const width of [36, 144]) it(`bounds repeated sync cell pictures at ${width}pt`, () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/table-picture.docx", import.meta.url)));
  const media = readZipArchiveEntries(input).get("word/media/image1.png")!;
  const picture = `<w:p><w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="${width * 12700}" cy="457200"/><a:blip r:embed="image"/></wp:inline></w:drawing></w:r></w:p>`;
  const source = createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="4320"/></w:tblGrid>${Array.from({length: 3}, (_, row) => `<w:tr><w:tc>${picture.repeat(2)}</w:tc><w:tc><w:p><w:r><w:t>Right${row}</w:t></w:r></w:p></w:tc></w:tr>`).join("")}</w:tbl></w:body></w:document>`),
    "word/_rels/document.xml.rels": new TextEncoder().encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": media
  });
  const files = new Map([["/doc.docx", source]]), args = ["--convert-to", "pdf", "/doc.docx"];
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  const pdf = files.get("/doc.pdf")!.slice();
  assert.equal(runSofficeCliSync(args, files).exitCode, 0);
  assert.deepEqual(files.get("/doc.pdf"), pdf);
  assert.deepEqual(files.get("/doc.docx"), source);
  const document = PdfDocument.load(pdf);
  assert.equal(document.pageCount, 1);
  const display = document.getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Right0Right1Right2");
  assert.equal(display.images.length, 6);
  for (const image of display.images) {
    assert.ok(image.matrix[0] <= 72 - 10.8, `picture width ${image.matrix[0]}`);
    assert.equal(image.matrix[0] / image.matrix[3], width / 36);
    assert.deepEqual(image.decodedRgba, decodePngImage(media).data);
  }
});

for (const missing of [false, true]) it(`preserves sync source and output on ${missing ? "missing" : "corrupt"} cell media`, () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-sync-picture-grid/font12-zero.docx", import.meta.url)));
  const entries = readZipArchiveEntries(input), name = [...entries.keys()].find(name => name.startsWith("word/media/"))!;
  if (missing) entries.delete(name); else entries.set(name, Uint8Array.of(1));
  const source = createStoredZipArchive(Object.fromEntries(entries)), original = source.slice(), previous = Uint8Array.of(2);
  const files = new Map([["/doc.docx", source], ["/doc.pdf", previous]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/doc.docx"], files).exitCode, 1);
  assert.deepEqual(source, original);
  assert.deepEqual(files.get("/doc.pdf"), previous);
  assert.equal(files.size, 2);
});

it("keeps JPEG pixels and dimensions in a sync table cell", () => {
  const input = new Uint8Array(readFileSync(new URL("./fixtures/docx-sync-picture-grid/font12-zero.docx", import.meta.url)));
  const entries = readZipArchiveEntries(input), name = [...entries.keys()].find(name => name.startsWith("word/media/"))!;
  const jpeg = encodeJpeg(decodePngImage(entries.get(name)!));
  entries.set(name, jpeg);
  const files = new Map([["/doc.docx", createStoredZipArchive(Object.fromEntries(entries))]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/doc.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const display = PdfDocument.load(files.get("/doc.pdf")!).getPage(0).evaluateDisplayList();
  assert.equal(display.glyphs.find(glyph => glyph.unicode === "R")!.matrix[4], 132);
  assert.equal(display.images.length, 1);
  assert.equal(display.images[0]!.matrix[0], 36);
  assert.equal(display.images[0]!.matrix[3], 36);
  assert.deepEqual(display.images[0]!.decodedRgba, decodeJpegImage(jpeg).data);
});
