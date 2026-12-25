import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, dictGet, encodePng } from "@poe-code/pdf-ast";
import { PDFArray, PDFDict, PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const fixture = new Uint8Array(readFileSync(new URL("./fixtures/pdf-tags.docx", import.meta.url)));
const archival = {SelectPdfVersion: {type: "long", value: "1"}};
const encode = (value: string) => new TextEncoder().encode(value);
const document = (body: string, extra: Record<string, Uint8Array> = {}) => createStoredZipArchive({
  "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main" xmlns:wp="http://schemas.openxmlformats.org/drawingml/2006/wordprocessingDrawing" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main" xmlns:pic="http://schemas.openxmlformats.org/drawingml/2006/picture" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><w:body>${body}<w:sectPr><w:pgSz w:w="2880" w:h="2880"/><w:pgMar w:top="300" w:bottom="300" w:left="300" w:right="300"/></w:sectPr></w:body></w:document>`), ...extra
});
const paragraph = (value: string, properties = "") => `<w:p><w:pPr>${properties}</w:pPr><w:r><w:t>${value}</w:t></w:r></w:p>`;
const transparent = document(paragraph("Text behind image", '<w:shd w:val="clear" w:fill="00FF00"/>') +
  '<w:p><w:r><w:drawing><wp:anchor simplePos="0" behindDoc="0"><wp:wrapNone/><wp:positionH relativeFrom="page"><wp:posOffset>190500</wp:posOffset></wp:positionH><wp:positionV relativeFrom="page"><wp:posOffset>190500</wp:posOffset></wp:positionV><wp:extent cx="914400" cy="457200"/><a:graphic><a:graphicData><pic:pic><pic:blipFill><a:blip r:embed="image"/></pic:blipFill></pic:pic></a:graphicData></a:graphic></wp:anchor></w:drawing></w:r></w:p>' + paragraph("After", "<w:pageBreakBefore/>"), {
    "word/_rels/document.xml.rels": encode('<Relationships><Relationship Id="image" Target="media/image.png"/></Relationships>'),
    "word/media/image.png": encodePng({width: 2, height: 1, data: Uint8Array.of(255, 0, 0, 128, 0, 0, 255, 255)})
  });

for (const part of [1, 2, 3]) for (const route of ["sync", "async", "retained", "command"] as const) {
  const archival = {SelectPdfVersion: {type: "long", value: String(part)}};
  async function convert(filter: Record<string, unknown>, input: Uint8Array = fixture) {
    const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(filter)}`, "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    try {
      const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
        : route === "retained" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
        : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
          signal: new AbortController().signal, stdin: toByteSource(""), ...io});
      assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
      assert.deepEqual(files.get("/input.docx"), original);
      return route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    } finally {await fs.destroy();}
  }

  it(`exports PDF/A-${part}b with embedded fonts and an RGB output intent (${route})`, async () => {
    const bytes = await convert(archival), pdf = await PDFDocument.load(bytes);
    assert.equal(new TextDecoder().decode(bytes.subarray(0, 8)), part === 1 ? "%PDF-1.4" : "%PDF-1.7");
    const metadata = pdf.catalog.lookup(PDFName.of("Metadata"));
    assert.ok(metadata instanceof PDFRawStream);
    const xmp = new TextDecoder().decode(decodePDFRawStream(metadata).decode());
    assert.ok(xmp.includes(`<pdfaid:part>${part}</pdfaid:part>`));
    assert.ok(xmp.includes('<pdfaid:conformance>B</pdfaid:conformance>'));
    const intent = pdf.catalog.lookup(PDFName.of("OutputIntents"), PDFArray).lookup(0, PDFDict);
    assert.equal(intent.lookup(PDFName.of("S"), PDFName).decodeText(), "GTS_PDFA1");
    const profileStream = intent.lookup(PDFName.of("DestOutputProfile"));
    assert.ok(profileStream instanceof PDFRawStream);
    const profile = decodePDFRawStream(profileStream).decode();
    assert.equal(new TextDecoder().decode(profile.subarray(16, 20)), "RGB ");
    assert.ok(pdf.catalog.has(PDFName.of("StructTreeRoot")));
    assert.ok(pdf.context.trailerInfo.ID);
    for (const page of pdf.getPages()) {
      for (const [, font] of page.node.Resources()!.lookup(PDFName.of("Font"), PDFDict).entries()) {
        const dictionary = pdf.context.lookup(font, PDFDict);
        const descendants = dictionary.lookupMaybe(PDFName.of("DescendantFonts"), PDFArray);
        const descriptor = (descendants ? descendants.lookup(0, PDFDict) : dictionary).lookup(PDFName.of("FontDescriptor"), PDFDict);
        assert.ok(descriptor.has(PDFName.of("FontFile2")) || descriptor.has(PDFName.of("FontFile3")));
      }
    }
    const plain = await convert({UseTaggedPDF: false}), ordinary = await PDFDocument.load(plain);
    assert.equal(ordinary.catalog.has(PDFName.of("OutputIntents")), false);
    assert.equal(ordinary.catalog.has(PDFName.of("StructTreeRoot")), false);
    assert.equal(PdfDocument.load(bytes).extractText(), PdfDocument.load(plain).extractText());
    assert.deepEqual(PdfDocument.load(bytes).getPage(0).renderToPng(), PdfDocument.load(plain).getPage(0).renderToPng());
  });

  it(`PDF/A-${part} forces tagging and disables password encryption (${route})`, async () => {
    const bytes = await convert({...archival, UseTaggedPDF: false, EncryptFile: true, DocumentOpenPassword: "ignored"});
    const pdf = await PDFDocument.load(bytes);
    assert.ok(pdf.catalog.has(PDFName.of("StructTreeRoot")));
    assert.equal(pdf.context.trailerInfo.Encrypt, undefined);
  });

  it(`PDF/A-${part} preserves selected pages and Unicode text (${route})`, async () => {
    const input = document(paragraph("First page") + paragraph("Łódź Отчёт Καλημέρα", "<w:pageBreakBefore/>"));
    const bytes = await convert({SelectPdfVersion: {type: "long", value: part}, PageRange: "2,1,2"}, input);
    const pdf = PdfDocument.load(bytes), ordinary = PdfDocument.load(await convert({}, input));
    assert.equal(pdf.pageCount, 3);
    for (const [index, source] of [1, 0, 1].entries()) assert.equal(pdf.getPage(index).extractText(), ordinary.getPage(source).extractText());
  });

  if (part !== 1) it(`preserves transparency and searchable text in PDF/A-${part} (${route})`, async () => {
    const plain = PdfDocument.load(await convert({}, transparent));
    const archived = PdfDocument.load(await convert(archival, transparent));
    assert.equal(archived.extractText(), plain.extractText());
    assert.ok([...archived.cos.objects.values()].some(object => object.value.kind === "stream" && dictGet(object.value.dict, "SMask")));
    assert.deepEqual(archived.getPage(0).renderToPng({scale: 2}), plain.getPage(0).renderToPng({scale: 2}));
  });

  if (part === 1) it(`flattens transparency against actual page content and keeps searchable text (${route})`, async () => {
    const plain = PdfDocument.load(await convert({}, transparent));
    const archived = PdfDocument.load(await convert(archival, transparent));
    assert.equal(archived.extractText(), plain.extractText());
    for (const object of archived.cos.objects.values()) {
      if (object.value.kind === "stream") assert.equal(dictGet(object.value.dict, "SMask"), undefined);
    }
    assert.deepEqual(archived.getPage(0).renderToPng({scale: 2}), plain.getPage(0).renderToPng({scale: 2}));
    assert.equal(archived.getPage(1).evaluateDisplayList().images.length, 0, "unaffected pages retain vector content");
  });
}

it("embeds the Japanese font and UTF-16 character map, including supplementary characters", async () => {
  const text = "東京 𠮷", input = document(paragraph(text)), files = new Map([["/input.docx", input]]);
  assert.equal((await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files)).exitCode, 0);
  const plain = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal((await runSofficeCli(["--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(archival)}`, "/input.docx"], files)).exitCode, 0);
  const bytes = files.get("/input.pdf")!, pdf = await PDFDocument.load(bytes);
  const font = pdf.getPage(0).node.Resources()!.lookup(PDFName.of("Font"), PDFDict).lookup(PDFName.of("Unicode"), PDFDict);
  const encoding = font.lookup(PDFName.of("Encoding"));
  assert.ok(encoding instanceof PDFRawStream, "predefined non-Identity CMaps must be embedded");
  assert.ok(new TextDecoder().decode(decodePDFRawStream(encoding).decode()).includes("begincidchar"));
  const archived = PdfDocument.load(bytes);
  assert.equal(archived.extractText().trim(), text);
  const original = plain.getPage(0).evaluateDisplayList().glyphs;
  const embedded = archived.getPage(0).evaluateDisplayList().glyphs;
  assert.deepEqual(embedded.map(g => [g.unicode, g.fontSize, g.matrix, g.advanceWidth, g.color]),
    original.map(g => [g.unicode, g.fontSize, g.matrix, g.advanceWidth, g.color]));
  // The preview's unembedded Japanese fallback lacks U+20BB7. PDF/A embeds it;
  // native MuPDF also draws and extracts the supplementary character correctly.
  for (const [index, glyph] of embedded.entries()) {
    if (glyph.unicode.trim()) assert.ok(glyph.outline?.segments.length, `embedded outline for ${glyph.unicode}`);
    if (original[index]!.outline?.segments.length) assert.deepEqual(glyph.outline, original[index]!.outline);
  }
});
