import assert from "node:assert/strict";
import { it } from "node:test";
import { PDFDocument, PDFRef, PDFDict, PDFName, PDFHexString, PDFString, PDFArray, PDFNumber } from "pdf-lib";
import { PdfDocument, parseTrueTypeFont } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import {docxEmbeddedFont} from "./docx-pdf-font.js";

const encode = (text: string) => new TextEncoder().encode(text);
function document(invalid = false) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t xml:space="preserve">Before </w:t></w:r><w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="2"/><w:r><w:t>MARKER</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/><w:t xml:space="preserve"> after</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/><w:t>END</w:t></w:r><w:commentRangeEnd w:id="2"/><w:r><w:commentReference w:id="2"/></w:r></w:p>${invalid ? '<w:sectPr><w:pgSz w:w="0"/></w:sectPr>' : ''}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'),
    "word/comments.xml": encode('<w:comments xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:comment w:id="1" w:author="Zoë Ω" w:date="2026-12-01T12:30:00Z"><w:p><w:r><w:t>COMMENT café 😀</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:comment><w:comment w:id="2" w:author="Other"><w:p><w:r><w:t>Across pages</w:t></w:r></w:p></w:comment></w:comments>')
  });
}

it("exports ordinary DOCX comments at range ends, respecting ExportNotes without changing body layout", async () => {
  const source = document(), original = source.slice(), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  let control: unknown;
  for (const enabled of [undefined, true, false]) {
    const args = ["--convert-to", enabled === undefined ? "pdf" : `pdf:writer_pdf_Export:{"ExportNotes":{"type":"boolean","value":"${enabled}"}}`, "/input.docx"];
    let stderr = "";
    const execute = () => createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal((await execute()).exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/input.pdf"), pdf = await PDFDocument.load(output), parsed = PdfDocument.load(output);
    const body = pdf.getPages().map((_, index) => parsed.getPage(index).evaluateDisplayList().glyphs);
    if (control) assert.deepEqual(body, control); else control = body;
    assert.ok(!parsed.extractText().includes("COMMENT"));
    for (const [index, page] of pdf.getPages().entries()) {
      const annotations = page.node.Annots();
      assert.equal(annotations?.size() ?? 0, enabled === false ? 0 : 1);
      if (enabled === false) continue;
      assert.ok(annotations!.get(0) instanceof PDFRef, "comments must be indirect objects for reader enumeration and editing");
      const annotation = annotations!.lookup(0, PDFDict);
      assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Text");
      assert.equal(annotation.lookup(PDFName.of("Contents"), PDFString, PDFHexString).decodeText(), index === 0 ? "COMMENT café 😀\nSecond line" : "Across pages");
      assert.equal(annotation.lookup(PDFName.of("T"), PDFString, PDFHexString).decodeText(), index === 0 ? "Zoë Ω" : "Other");
      const glyphs = body[index]!, label = glyphs.map(g => g.unicode).join("");
      const end = index === 0 ? label.indexOf("MARKER") + 5 : label.indexOf("END") + 2;
      const glyph = glyphs[end]!;
      const rect = annotation.lookup(PDFName.of("Rect"), PDFArray);
      // The retained glyph origin is 0.1pt right of the character layout.
      assert.ok(Math.abs(rect.lookup(2, PDFNumber).asNumber() - rect.lookup(0, PDFNumber).asNumber() - 0.05) < 0.00001);
      assert.ok(Math.abs(rect.lookup(0, PDFNumber).asNumber() - (glyph.bbox[2] - 0.1)) < 0.1, "anchor follows the final range glyph in layout coordinates");
      assert.ok(rect.lookup(1, PDFNumber).asNumber() <= glyph.bbox[3] && rect.lookup(3, PDFNumber).asNumber() >= glyph.bbox[1]);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    await writeFuseFile(fs, "/input.docx", document(true));
    assert.notEqual((await execute()).exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), output, "failed conversion preserves prior output");
    await writeFuseFile(fs, "/input.docx", source);
  }
});

it("preserves the reported DOCX comment through file conversion and page selection", async () => {
  const { readFile } = await import("node:fs/promises");
  const { runSofficeFileCli } = await import("./index.js");
  const source = new Uint8Array(await readFile(new URL("./fixtures/docx-note-comment.docx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  for (const enabled of [true, false]) {
    let stderr = "";
    const result = await runSofficeFileCli(["--convert-to", `pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"1"},"ExportNotes":{"type":"boolean","value":"${enabled}"}}`, "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    const output = await readFuseFile(fs, "/input.pdf");
    const pdf = await PDFDocument.load(output), annotations = pdf.getPage(0).node.Annots();
    assert.equal(annotations?.size() ?? 0, enabled ? 1 : 0);
    if (enabled) {
      assert.ok(annotations!.get(0) instanceof PDFRef, "comments must be indirect objects for reader enumeration and editing");
      const annotation = annotations!.lookup(0, PDFDict);
      assert.equal(annotation.lookup(PDFName.of("Contents"), PDFString, PDFHexString).decodeText(), "COMMENT MARKER");
      assert.equal(annotation.lookup(PDFName.of("T"), PDFString, PDFHexString).decodeText(), "Review Author");
      assert.equal(annotation.lookup(PDFName.of("M"), PDFString, PDFHexString).decodeText(), "D:20260101000000Z");
      const rect = annotation.lookup(PDFName.of("Rect"), PDFArray);
      // Recorded actual WASM rectangle, including its one-twip width.
      assert.deepEqual(rect.asArray().map(value => (value as PDFNumber).asNumber()), [180.05, 706.2, 180.1, 720]);
    }
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), source);
    assert.ok(!PdfDocument.load(output).extractText().includes("COMMENT"));
  }
});

it("anchors point comments after trimmed and wrapped Unicode text and shaped RTL ranges", async () => {
  const { runSofficeFileCli } = await import("./index.js");
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w"><w:body><w:p><w:r><w:t xml:space="preserve">   ${"wrapping café ".repeat(20)}END</w:t><w:commentReference w:id="1"/></w:r></w:p><w:p><w:pPr><w:bidi/></w:pPr><w:commentRangeStart w:id="2"/><w:r><w:t>مرحبا</w:t></w:r><w:commentRangeEnd w:id="2"/><w:r><w:commentReference w:id="2"/></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="c" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'),
    "word/comments.xml": encode('<w:comments xmlns:w="w"><w:comment w:id="1" w:author="A"><w:p><w:r><w:t>Point</w:t></w:r></w:p></w:comment><w:comment w:id="2" w:author="B"><w:p><w:r><w:t>نص التعليق</w:t></w:r></w:p></w:comment></w:comments>')
  });
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", source);
  let stderr = "";
  assert.equal((await runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}})).exitCode, 0, stderr);
  const output = await readFuseFile(fs, "/input.pdf"), pdf = await PDFDocument.load(output);
  const annotations = pdf.getPage(0).node.Annots()!;
  assert.equal(annotations.size(), 2);
  const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
  const last = glyphs.filter(g => g.unicode === "D").at(-1)!;
  const point = annotations.lookup(0, PDFDict).lookup(PDFName.of("Rect"), PDFArray);
  // This long Carlito line accumulates a difference between original hmtx
  // advances and PDF integer widths. Check the layout endpoint from the font
  // program, retaining a half-twip bound instead of widening the glyph tolerance.
  const line = glyphs.filter(g => g.baselineY === last.baselineY);
  const font = parseTrueTypeFont(docxEmbeddedFont("Regular", "Carlito").bytes);
  assert.ok(line.every(g => g.fontName === "Carlito-Regular"));
  const width = line.reduce((sum, g) => sum + font.getAdvanceWidthUnits(font.getGlyphId(g.unicode.codePointAt(0)!)) * g.fontSize / font.unitsPerEm, 0);
  assert.ok(Math.abs(point.lookup(0, PDFNumber).asNumber() - (line[0]!.matrix[4] - 0.1 + width)) <= 0.025);
  assert.ok(point.lookup(1, PDFNumber).asNumber() < last.bbox[3]);
  const rtl = annotations.lookup(1, PDFDict);
  assert.equal(rtl.lookup(PDFName.of("Contents"), PDFString, PDFHexString).decodeText(), "نص التعليق");
  const arabic = glyphs.filter(g => [...g.unicode].some(c => c.codePointAt(0)! >= 0x600));
  const rect = rtl.lookup(PDFName.of("Rect"), PDFArray);
  assert.ok(Math.abs(rect.lookup(0, PDFNumber).asNumber() - Math.min(...arabic.map(g => g.bbox[0]))) < 2);
});

for (const range of ["2", "2,1,2"]) it(`keeps independent comment objects on selected pages (${range})`, async () => {
  const { runSofficeFileCli } = await import("./index.js");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", document());
  let stderr = "";
  const filter = JSON.stringify({PageRange: range, UseTaggedPDF: true});
  const result = await runSofficeFileCli(["--convert-to", `pdf:writer_pdf_Export:${filter}`, "/input.docx"], {filesystem: fs, stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  const pdf = await PDFDocument.load(await readFuseFile(fs, "/input.pdf"));
  const refs = new Set<string>();
  for (const [index, page] of pdf.getPages().entries()) {
    const notes = page.node.Annots()!;
    assert.equal(notes.size(), 1);
    assert.ok(notes.get(0) instanceof PDFRef);
    refs.add(notes.get(0).toString());
    assert.equal(notes.lookup(0, PDFDict).lookup(PDFName.of("Contents"), PDFString, PDFHexString).decodeText(), range.split(",")[index] === "2" ? "Across pages" : "COMMENT café 😀\nSecond line");
  }
  assert.equal(refs.size, pdf.getPageCount(), "repeated pages own separate editable comments");
  assert.ok(pdf.catalog.lookup(PDFName.of("StructTreeRoot"), PDFDict));
});

it("keeps async byte API comment anchors at layout range endpoints on each page", async () => {
  const {runSofficeCli} = await import("./index.js");
  const source = document(), original = source.slice();
  const files = new Map([["/input.docx", source]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  const output = files.get("/input.pdf")!, pdf = await PDFDocument.load(output), parsed = PdfDocument.load(output);
  assert.equal(pdf.getPageCount(), 2);
  for (const [index, page] of pdf.getPages().entries()) {
    const annotations = page.node.Annots()!;
    assert.equal(annotations.size(), 1);
    const rect = annotations.lookup(0, PDFDict).lookup(PDFName.of("Rect"), PDFArray);
    const glyphs = parsed.getPage(index).evaluateDisplayList().glyphs;
    const label = glyphs.map(glyph => glyph.unicode).join("");
    const end = index === 0 ? label.indexOf("MARKER") + 5 : label.indexOf("END") + 2;
    // Retained DOCX paints glyphs 0.1pt to the right of the layout origin.
    // GetCharRect stays on the layout twip grid; keep the endpoint tolerance.
    assert.ok(Math.abs(rect.lookup(0, PDFNumber).asNumber() - (glyphs[end]!.bbox[2] - 0.1)) < 0.05,
      "comment follows the range endpoint independently of the glyph origin offset");
  }
});
