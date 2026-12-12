import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { it } from "node:test";
import { PDFDocument, PDFName, PDFRawStream, decodePDFRawStream } from "pdf-lib";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeFileCli } from "./index.js";

const encode = (value: string) => new TextEncoder().encode(value);
const dc = "http://purl.org/dc/elements/1.1/";
function document(format: string, subject?: string, namespace = dc) {
  const metadata = `<d:title>Other title</d:title><d:creator>Other author</d:creator>${subject === undefined ? "" : `<d:subject>${subject}</d:subject>`}`;
  return createStoredZipArchive(format === "odt" ? {
    "content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Body stays here.</text:p></office:text></office:body></office:document-content>'),
    "meta.xml": encode(`<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:d="${namespace}"><office:meta>${metadata}</office:meta></office:document-meta>`)
  } : {
    "word/document.xml": encode('<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>Body stays here.</w:t></w:r></w:p></w:body></w:document>'),
    "docProps/core.xml": encode(`<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:d="${namespace}">${metadata}</cp:coreProperties>`)
  });
}
async function convert(source: Uint8Array, format: string, route = "command", formatSpec = "pdf") {
  const fs = createMemoryFuseFileSystem(), input = `/input.${format}`;
  await writeFuseFile(fs, input, source);
  const args = ["--headless", "--convert-to", formatSpec, "--outdir", "/output", input];
  let diagnostic = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { diagnostic += new TextDecoder().decode(bytes); }}};
  const result = route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, 0, diagnostic);
  assert.deepEqual(await readFuseFile(fs, input), source);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "output"]);
  return readFuseFile(fs, "/output/input.pdf");
}
function sameBody(actual: Uint8Array, expected: Uint8Array) {
  const a = PdfDocument.load(actual), b = PdfDocument.load(expected);
  assert.equal(a.pageCount, b.pageCount);
  assert.equal(a.extractText(), b.extractText());
  for (let page = 0; page < a.pageCount; page++) {
    const body = (pdf: PdfDocument) => pdf.getPage(page).evaluateDisplayList().glyphs.map(({unicode, bbox, fontSize, fontName}) => ({unicode, bbox, fontSize, fontName}));
    assert.deepEqual(body(a), body(b));
  }
}
// Recorded LibreOffice WASM 2.7.2 results: Subject is "Budget review", or empty
// for the controls. Each attached document changes only this authored property.
for (const format of ["odt", "docx"]) {
  for (const route of ["command", "file"]) it(`preserves recorded ${format} PDF subject (${route})`, async () => {
    const fixture = async (name: string) => new Uint8Array(await readFile(new URL(`./fixtures/pdf-document-subject/${format}-metadata-${name}.${format}`, import.meta.url)));
    const plain = await convert(await fixture("plain"), format, route), output = await convert(await fixture("subject"), format, route);
    assert.equal((await PDFDocument.load(output)).getSubject(), "Budget review");
    assert.equal((await PDFDocument.load(plain)).getSubject() ?? "", "");
    sameBody(output, plain);
    const {subject: actualSubject, ...actual} = PdfDocument.load(output).getMetadata();
    const {subject: plainSubject, ...expected} = PdfDocument.load(plain).getMetadata();
    assert.equal(actualSubject, "Budget review");
    assert.ok(!plainSubject);
    assert.deepEqual(actual, expected);
  });
  for (const [label, xml, expected, namespace] of [
    ["Unicode and entities", "  café 李 &#x1F600; &amp; &lt; &#38;amp; <![CDATA[<raw>&amp;]]>  ", "  café 李 😀 & < &amp; <raw>&amp;  ", dc],
    ["long Unicode", "é😀&amp;".repeat(3000), "é😀&".repeat(3000), dc],
    ["absent", undefined, "", dc],
    ["empty", "", "", dc],
    ["unrelated namespace", "Wrong subject", "", "urn:unrelated"]
  ] as const) it(`preserves ${format} PDF subject semantics: ${label}`, async () => {
    const output = await convert(document(format, xml, namespace), format);
    assert.equal((await PDFDocument.load(output)).getSubject() ?? "", expected);
    assert.equal(PdfDocument.load(output).extractText().trim(), "Body stays here.");
  });
  it(`keeps ${format} PDF/A subject consistent with archival metadata`, async () => {
    const output = await convert(document(format, "Review &amp; café 😀"), format, "file", 'pdf:writer_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"1"}}');
    const pdf = await PDFDocument.load(output);
    assert.equal(pdf.getSubject(), "Review & café 😀");
    assert.equal(pdf.getTitle(), "Other title");
    const stream = pdf.catalog.lookup(PDFName.of("Metadata"));
    assert.ok(stream instanceof PDFRawStream);
    const xml = new TextDecoder().decode(decodePDFRawStream(stream).decode());
    assert.ok(xml.includes('<dc:description><rdf:Alt><rdf:li xml:lang="x-default">Review &amp; café 😀</rdf:li></rdf:Alt></dc:description>'));
    assert.ok(xml.includes('<dc:title><rdf:Alt><rdf:li xml:lang="x-default">Other title</rdf:li></rdf:Alt></dc:title>'));
  });
  for (const mode of ["cancel", "output-limit"] as const) it(`preserves ${format} source and destination on subject ${mode}`, async () => {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error("cancel subject");
    const source = document(format, "é😀&amp;".repeat(3000)), previous = encode("previous output"), input = `/input.${format}`;
    await writeFuseFile(fs, input, source); await writeFuseFile(fs, "/input.pdf", previous);
    await assert.rejects(runSofficeFileCli(["--convert-to", "pdf", input], {filesystem: fs, signal: controller.signal,
      limits: mode === "output-limit" ? {maxOutputBytes: 100} : {}, inputBudget: {check() { if (mode === "cancel") setTimeout(() => controller.abort(failure), 0); }}, stdout: {async write() {}}, stderr: {async write() {}}}),
      error => mode === "cancel" ? error === failure : error instanceof RangeError);
    assert.deepEqual(await readFuseFile(fs, input), source); assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), [`input.${format}`, "input.pdf"]);
  });
}
