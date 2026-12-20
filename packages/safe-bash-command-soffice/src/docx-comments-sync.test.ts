import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PDFArray, PDFDict, PDFDocument, PDFHexString, PDFName, PDFNumber, PDFRef, PDFString} from "pdf-lib";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createStoredZipArchive, runSofficeCliSync} from "./index.js";

const encode = (text: string) => new TextEncoder().encode(text);
const filter = (enabled?: boolean) => enabled === undefined ? "pdf"
  : `pdf:writer_pdf_Export:${JSON.stringify({ExportNotes: {type: "boolean", value: String(enabled)}})}`;

// Recorded Matbee 2.7.2 / LibreOfficeDev 24.8.8.0.0 Emscripten, wrapper
// b72a3d584bc28c5111afafcf25def7a24fb5fcb0: default and explicit true each
// emit one Text annotation, false emits none. Contents="COMMENT MARKER",
// T="Review Author, 01/01/26, ", M="D:00000000000000Z". Our existing PDF
// writer stores the same author/date separately in T and M. Rectangle shape
// and whole-document visual parity are independently outside this control.
for (const enabled of [undefined, true, false]) it(`sync DOCX retains recorded comment metadata with ExportNotes=${enabled ?? "default"}`, async () => {
  const source = new Uint8Array(await readFile(new URL("./fixtures/docx-note-comment.docx", import.meta.url)));
  const original = source.slice(), files = new Map([["/input.docx", source]]);
  const control = runSofficeCliSync(["--convert-to", filter(false), "/input.docx"], files);
  assert.equal(control.exitCode, 0, control.stderr);
  const body = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList({hideAnnotations: true});
  const result = runSofficeCliSync(["--headless", "--convert-to", filter(enabled), "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.docx"), original);
  const output = files.get("/input.pdf")!, parsed = PdfDocument.load(output), pdf = await PDFDocument.load(output);
  assert.equal(pdf.getPageCount(), 1);
  assert.deepEqual({...parsed.getPage(0).evaluateDisplayList({hideAnnotations: true}), annotations: []}, body, "comment export preserves all body painting");
  assert.ok(!parsed.extractText().includes("COMMENT"));
  const annotations = pdf.getPage(0).node.Annots();
  assert.equal(annotations?.size() ?? 0, enabled === false ? 0 : 1);
  if (enabled === false) return;
  assert.ok(annotations!.get(0) instanceof PDFRef, "comment is independently editable");
  const annotation = annotations!.lookup(0, PDFDict);
  assert.equal(annotation.lookup(PDFName.of("Subtype"), PDFName).toString(), "/Text");
  assert.equal(annotation.lookup(PDFName.of("Contents"), PDFString, PDFHexString).decodeText(), "COMMENT MARKER");
  assert.equal(annotation.lookup(PDFName.of("T"), PDFString, PDFHexString).decodeText(), "Review Author");
  assert.equal(annotation.lookup(PDFName.of("M"), PDFString, PDFHexString).decodeText(), "D:20260101000000Z");
});

function rangedDocument(invalid = false) {
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w"><w:body><w:p><w:commentRangeStart w:id="1"/><w:commentRangeStart w:id="2"/><w:r><w:t>Before MARKER</w:t></w:r><w:commentRangeEnd w:id="1"/><w:r><w:commentReference w:id="1"/><w:t> after</w:t></w:r></w:p><w:p><w:r><w:br w:type="page"/><w:t>END</w:t></w:r><w:commentRangeEnd w:id="2"/><w:r><w:commentReference w:id="2"/></w:r></w:p><w:p><w:r><w:t>Point</w:t><w:commentReference w:id="3"/></w:r></w:p>${invalid ? '<w:sectPr><w:pgSz w:w="0"/></w:sectPr>' : ''}</w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="notes" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="review/comments.xml"/></Relationships>'),
    "word/review/comments.xml": encode('<w:comments xmlns:w="w"><w:comment w:id="1" w:author="Zoë Ω" w:date="2026-12-01T12:30:00Z"><w:p><w:r><w:t>COMMENT café 😀 &amp;</w:t><w:tab/><w:t>tab</w:t><w:br/><w:t>break</w:t></w:r></w:p><w:p><w:r><w:t>Second line</w:t></w:r></w:p></w:comment><w:comment w:id="2" w:author="Other"><w:p><w:r><w:t>Across pages</w:t></w:r></w:p></w:comment><w:comment w:id="3"><w:p><w:r><w:t>Point note</w:t></w:r></w:p></w:comment></w:comments>')
  });
}

it("sync comments retain Unicode, point and cross-page endpoints through page selection", async () => {
  const source = rangedDocument(), original = source.slice(), files = new Map([["/input.docx", source]]);
  for (const range of [undefined, "2,1"]) {
    const result = runSofficeCliSync(["--convert-to", range ? `pdf:writer_pdf_Export:${JSON.stringify({ExportNotes: true, PageRange: range})}` : "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    const output = files.get("/input.pdf")!, pdf = await PDFDocument.load(output), parsed = PdfDocument.load(output);
    const order = range ? [1, 0] : [0, 1], refs = new Set<string>();
    assert.equal(pdf.getPageCount(), order.length);
    for (const [index, originalPage] of order.entries()) {
      const annotations = pdf.getPage(index).node.Annots()!;
      assert.equal(annotations?.size() ?? 0, originalPage === 0 ? 1 : 2);
      for (let note = 0; note < annotations.size(); note++) {
        assert.ok(annotations.get(note) instanceof PDFRef);
        refs.add(annotations.get(note).toString());
        const annotation = annotations.lookup(note, PDFDict);
        assert.equal(annotation.lookup(PDFName.of("Contents"), PDFString, PDFHexString).decodeText(), originalPage === 0 ? "COMMENT café 😀 &\ttab\nbreak\nSecond line" : note === 0 ? "Across pages" : "Point note");
        const glyphs = parsed.getPage(index).evaluateDisplayList().glyphs;
        const label = originalPage === 0 ? "MARKER" : note === 0 ? "END" : "Point";
        const text = glyphs.map(g => g.unicode).join("");
        const glyph = glyphs[text.indexOf(label) + label.length - 1]!;
        const rect = annotation.lookup(PDFName.of("Rect"), PDFArray);
        assert.ok(Math.abs(rect.lookup(0, PDFNumber).asNumber() - glyph.bbox[2]) < 0.1, "anchor follows its endpoint on the selected page");
        assert.ok(rect.lookup(1, PDFNumber).asNumber() <= glyph.bbox[3] && rect.lookup(3, PDFNumber).asNumber() >= glyph.bbox[1]);
      }
    }
    assert.equal(refs.size, order.reduce((count, page) => count + (page === 0 ? 1 : 2), 0));
    assert.deepEqual(files.get("/input.docx"), original);
  }
});

for (const failure of ["page-size", "page-range"]) it(`sync comment conversion preserves source and prior output on invalid ${failure}`, () => {
  const source = rangedDocument(failure === "page-size"), original = source.slice(), output = encode("existing output");
  const files = new Map([["/input.docx", source], ["/input.pdf", output]]);
  const spec = failure === "page-range" ? 'pdf:writer_pdf_Export:{"ExportNotes":true,"PageRange":"0"}' : "pdf";
  const result = runSofficeCliSync(["--convert-to", spec, "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, failure === "page-range" ? /Invalid PDF PageRange/ : /page dimension/);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.strictEqual(files.get("/input.pdf"), output);
});

it("sync comments follow wrapped and shaped endpoints without moving body glyphs", async () => {
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w"><w:body><w:p><w:r><w:t xml:space="preserve">   ${"wrapping café ".repeat(20)}END</w:t><w:commentReference w:id="1"/></w:r></w:p><w:p><w:pPr><w:bidi/></w:pPr><w:commentRangeStart w:id="2"/><w:r><w:t>مرحبا</w:t></w:r><w:commentRangeEnd w:id="2"/><w:r><w:commentReference w:id="2"/></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="c" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'),
    "word/comments.xml": encode('<w:comments xmlns:w="w"><w:comment w:id="1"><w:p><w:r><w:t>Point</w:t></w:r></w:p></w:comment><w:comment w:id="2"><w:p><w:r><w:t>نص التعليق</w:t></w:r></w:p></w:comment></w:comments>')
  });
  const files = new Map([["/input.docx", source]]);
  assert.equal(runSofficeCliSync(["--convert-to", filter(false), "/input.docx"], files).exitCode, 0);
  const control = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const output = files.get("/input.pdf")!, pdf = await PDFDocument.load(output);
  const glyphs = PdfDocument.load(output).getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(glyphs, control);
  const annotations = pdf.getPage(0).node.Annots()!;
  assert.equal(annotations.size(), 2);
  const point = annotations.lookup(0, PDFDict).lookup(PDFName.of("Rect"), PDFArray);
  const last = glyphs.filter(g => g.unicode === "D").at(-1)!;
  assert.ok(Math.abs(point.lookup(0, PDFNumber).asNumber() - last.bbox[2]) < 0.1);
  assert.ok(point.lookup(1, PDFNumber).asNumber() <= last.bbox[3] && point.lookup(3, PDFNumber).asNumber() >= last.bbox[1]);
  const rtl = annotations.lookup(1, PDFDict), rect = rtl.lookup(PDFName.of("Rect"), PDFArray);
  assert.equal(rtl.lookup(PDFName.of("Contents"), PDFString, PDFHexString).decodeText(), "نص التعليق");
  const arabic = glyphs.filter(g => [...g.unicode].some(c => c.codePointAt(0)! >= 0x600));
  assert.ok(Math.abs(rect.lookup(0, PDFNumber).asNumber() - Math.min(...arabic.map(g => g.bbox[0]))) < 2);
});

it("sync annotated paragraphs retain the existing shaping bound and atomic output", () => {
  const source = createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="w"><w:body><w:p><w:r><w:t>${"א".repeat(65537)}</w:t><w:commentReference w:id="1"/></w:r></w:p></w:body></w:document>`),
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="c" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/comments" Target="comments.xml"/></Relationships>'),
    "word/comments.xml": encode('<w:comments xmlns:w="w"><w:comment w:id="1"><w:p><w:r><w:t>Comment</w:t></w:r></w:p></w:comment></w:comments>')
  });
  const original = source.slice(), output = encode("existing output"), files = new Map([["/input.docx", source], ["/input.pdf", output]]);
  const result = runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /Word PDF bidi paragraph working limit exceeded/);
  assert.deepEqual(files.get("/input.docx"), original);
  assert.strictEqual(files.get("/input.pdf"), output);
});
