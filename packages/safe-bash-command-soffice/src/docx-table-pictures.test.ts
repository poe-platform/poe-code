import assert from "node:assert/strict";
import {readFileSync} from "node:fs";
import {it} from "node:test";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile, readFuseDirectory} from "@poe-code/safe-fs/core";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {decodePngImage} from "@poe-code/image-ast";
import {createStoredZipArchive, readZipArchiveEntries, runSofficeFileCli, createSofficeCommand} from "./index.js";

const input = new Uint8Array(readFileSync(new URL("./fixtures/table-picture.docx", import.meta.url)));
it("keeps the attached DOCX picture and neighboring text inside the source table", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/table-picture.docx", input);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--headless", "--convert-to", "pdf", "--outdir", "/", "/table-picture.docx"]),
    signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
    stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(await readFuseFile(fs, "/table-picture.docx"), input);
  const page = PdfDocument.load(await readFuseFile(fs, "/table-picture.pdf")).getPage(0);
  const display = page.evaluateDisplayList();
  assert.equal(display.images.length, 1);
  const image = display.images[0]!;
  const beside = display.glyphs.find(glyph => glyph.unicode === "B")!;
  assert.ok(beside.matrix[4] >= 306, `right cell text at ${beside.matrix[4]}`);
  assert.ok(beside.baselineY >= image.matrix[5] && beside.baselineY <= image.matrix[5] + 36);
  assert.equal(image.matrix[0], 36);
  assert.equal(image.matrix[4], 99.65);
});

const encode = (value: string) => new TextEncoder().encode(value);
const media = readZipArchiveEntries(input).get("word/media/image1.png")!;
const paragraph = (value: string) => `<w:p><w:r><w:t>${value}</w:t></w:r></w:p>`;
function fixture(pictures: number, rows: number, width = 36, valid = true) {
  const drawing = `<w:p><w:r><w:drawing><wp:inline distL="0" distR="0"><wp:extent cx="${width * 12700}" cy="457200"/><a:blip r:embed="image"/></wp:inline></w:drawing></w:r></w:p>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body><w:tbl><w:tblPr><w:tblCellMar><w:left w:w="120" w:type="dxa"/><w:right w:w="120" w:type="dxa"/></w:tblCellMar><w:tblBorders>${["top", "bottom", "left", "right", "insideH", "insideV"].map(edge => `<w:${edge} w:val="single" w:sz="8" w:color="123456"/>`).join("")}</w:tblBorders></w:tblPr><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="4320"/></w:tblGrid>${Array.from({length: rows}, (_, row) => `<w:tr><w:tc>${drawing.repeat(pictures)}${paragraph(`Left${row}`)}</w:tc><w:tc>${paragraph(`Right${row}`)}</w:tc></w:tr>`).join("")}</w:tbl>${paragraph("After")}<w:sectPr><w:pgMar w:left="1080" w:right="1080" w:top="1080" w:bottom="1080"/></w:sectPr></w:body></w:document>`),
    // Geometry below uses 54pt margins and Arial 10pt, independent of import defaults.
    "word/styles.xml": encode('<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="20"/></w:rPr></w:rPrDefault></w:docDefaults></w:styles>'),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": valid ? media : Uint8Array.of(1)
  });
}
async function convert(source: Uint8Array, valid = true) {
  const fs = createMemoryFuseFileSystem(), previous = encode("previous PDF");
  await writeFuseFile(fs, "/doc.docx", source); await writeFuseFile(fs, "/doc.pdf", previous);
  let stderr = "";
  const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(["--convert-to", "pdf", "/doc.docx"]), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, valid ? 0 : 1, stderr);
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), source);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
  const output = await readFuseFile(fs, "/doc.pdf");
  if (!valid) {assert.deepEqual(output, previous); return;}
  return PdfDocument.load(output).getPage(0).evaluateDisplayList();
}
for (const pictures of [0, 1, 2]) for (const rows of [1, 3])
it(`preserves unequal columns, borders and media with ${pictures} pictures per cell and ${rows} rows`, async () => {
  const source = fixture(pictures, rows), display = (await convert(source))!;
  assert.deepEqual(readZipArchiveEntries(source).get("word/media/image.png"), media);
  assert.equal(display.images.length, pictures * rows);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), Array.from({length: rows}, (_, row) => `Left${row}Right${row}`).join("") + "After");
  const left = display.glyphs.filter(glyph => glyph.unicode === "L"), right = display.glyphs.filter(glyph => glyph.unicode === "R");
  for (let row = 0; row < rows; row++) {
    assert.equal(left[row]!.matrix[4], 60.6);
    assert.equal(right[row]!.matrix[4], 132.6);
    if (!pictures) assert.equal(left[row]!.baselineY, right[row]!.baselineY);
    // Each row clears its pictures and following text, independently of font metrics.
    if (row) assert.ok(right[row - 1]!.baselineY - right[row]!.baselineY > pictures * 36);
    for (let picture = 0; picture < pictures; picture++) {
      const image = display.images[row * pictures + picture]!;
      assert.equal(image.matrix[4], 60.5);
      assert.equal(image.matrix[0], 36);
      assert.ok(left[row]!.baselineY < image.matrix[5]);
      if (!picture) assert.ok(right[row]!.baselineY > image.matrix[5] && right[row]!.baselineY < image.matrix[5] + 36);
      else assert.equal(display.images[row * pictures + picture - 1]!.matrix[5] - image.matrix[5], 36);
      assert.deepEqual(image.decodedRgba, decodePngImage(media).data);
    }
  }
  const lines = display.paths.filter(path => path.strokeColor);
  assert.ok(lines.length >= rows * 4);
  assert.ok(lines.some(path => path.segments.some(segment => segment.kind === "move" && segment.x === 126.5)), "source column divider");
});
it("fits oversized pictures inside their column", async () => {
  const display = (await convert(fixture(1, 2, 144)))!;
  for (const image of display.images) {assert.equal(image.matrix[0], 60); assert.equal(image.matrix[4], 60.5);}
});
it("rejects corrupt cell media without replacing existing output", async () => {await convert(fixture(1, 2, 36, false), false);});
for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves table source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), source = fixture(1, 2), previous = encode("previous PDF");
  await writeFuseFile(fs, "/doc.docx", source); await writeFuseFile(fs, "/doc.pdf", previous);
  const reason = new Error("cancel table PDF");
  await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", "/doc.docx"], {
    filesystem: {...fs, async publish(...args) {controller.abort(reason); return fs.publish!(...args);}}, signal: controller.signal,
    limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {},
    stdout: {async write() {}}, stderr: {async write() {}}
  }), error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/doc.docx"), source); assert.deepEqual(await readFuseFile(fs, "/doc.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["doc.docx", "doc.pdf"]);
});

it("still converts the attached merged table after retaining picture table grids", async () => {
  const source = new Uint8Array(readFileSync(new URL("./fixtures/merged-table.docx", import.meta.url)));
  const display = (await convert(source))!;
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), "Merged tableMERGEDLEFTRIGHT");
  const left = display.glyphs.find(glyph => glyph.unicode === "L")!;
  const right = display.glyphs.slice(18).find(glyph => glyph.unicode === "R")!;
  assert.equal(left.baselineY, right.baselineY);
  assert.ok(right.matrix[4] > left.matrix[4]);
});
for (const mergedFirst of [true, false])
it(`retains cell pictures when a merged row is ${mergedFirst ? "first" : "last"}`, async () => {
  const entries = readZipArchiveEntries(fixture(1, 1));
  const xml = new TextDecoder().decode(entries.get("word/document.xml")!);
  const merged = `<w:tr><w:tc><w:tcPr><w:gridSpan w:val="2"/></w:tcPr>${paragraph("Merged")}</w:tc></w:tr>`;
  entries.set("word/document.xml", encode(mergedFirst ? xml.replace("<w:tr>", merged + "<w:tr>") : xml.replace("</w:tbl>", merged + "</w:tbl>")));
  const display = (await convert(createStoredZipArchive(Object.fromEntries(entries))))!;
  assert.equal(display.images.length, 1);
  assert.deepEqual(display.images[0]!.decodedRgba, decodePngImage(media).data);
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join(""), mergedFirst ? "MergedLeft0Right0After" : "Left0Right0MergedAfter");
  const left = display.glyphs.find(glyph => glyph.unicode === "L")!;
  const right = display.glyphs.find(glyph => glyph.unicode === "R")!;
  assert.ok(Math.abs(left.matrix[4] - display.images[0]!.matrix[4] - 0.1) < 0.0001);
  assert.ok(right.matrix[4] > left.matrix[4] + display.images[0]!.matrix[0]);
  assert.ok(left.baselineY < display.images[0]!.matrix[5]);
  assert.ok(right.baselineY > display.images[0]!.matrix[5] && right.baselineY < display.images[0]!.matrix[5] + 36);
});
