import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { test } from "node:test";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

for (const format of ["odt", "docx"]) for (const variant of ["plain", "author"]) {
  test(`${format} PDF preserves ${variant} document author`, async () => {
    const input = new Uint8Array(await readFile(new URL(`./fixtures/pdf-author/${format}-metadata-${variant}.${format}`, import.meta.url)));
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, `/unrelated-filename.${format}`, input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", `/unrelated-filename.${format}`]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/unrelated-filename.${format}`), input);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/unrelated-filename.pdf"));
    assert.equal(pdf.getMetadata().author ?? "", variant === "author" ? "Ada Author" : "");
    assert.ok(pdf.extractText().trim().length > 0);
  });
}

for (const format of ["odt", "docx"]) test(`${format} PDF decodes XML author without changing body or layout`, async () => {
  const { createStoredZipArchive } = await import("./index.js");
  const { docxMetadata, docxDocumentPrefix, docxDocumentSuffix } = await import("./docx-parts.js");
  const encode = (value: string) => new TextEncoder().encode(value);
  const author = " résumé &amp; &lt;東京&gt; &#x1F600; &amp;amp; " + "é".repeat(8200);
  const expected = " résumé & <東京> 😀 &amp; " + "é".repeat(8200);
  const fs = createMemoryFuseFileSystem();
  const pdfs = [];
  for (const authored of [false, true]) {
    const tag = format === "odt" ? "meta:initial-creator" : "d:creator";
    const properties = `<m:properties xmlns:m="urn:metadata" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0" xmlns:d="http://purl.org/dc/elements/1.1/" xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><m:creator>Wrong namespace</m:creator><m:initial-creator>Wrong namespace</m:initial-creator><d:title>Independent title</d:title><cp:lastModifiedBy>Last editor</cp:lastModifiedBy>${format === "odt" ? "<d:creator>Last editor</d:creator>" : ""}${authored ? `<${tag}>${author}</${tag}>` : ""}</m:properties>`;
    const input = createStoredZipArchive(format === "docx" ? {
      ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
      "word/document.xml": encode(docxDocumentPrefix + "<w:p><w:r><w:t>Unchanged body</w:t></w:r></w:p>" + docxDocumentSuffix),
      "docProps/core.xml": encode(properties)
    } : {
      "mimetype": encode("application/vnd.oasis.opendocument.text"),
      "meta.xml": encode(properties),
      "content.xml": encode('<office:document-content xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" xmlns:text="urn:oasis:names:tc:opendocument:xmlns:text:1.0"><office:body><office:text><text:p>Unchanged body</text:p></office:text></office:body></office:document-content>')
    });
    await writeFuseFile(fs, `/input.${format}`, input);
    const result = await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", 'pdf:writer_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"1"}}', `/input.${format}`]),
      signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: { async write() {} }, stderr: { async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); } }
    });
    assert.equal(result.exitCode, 0);
    assert.deepEqual(await readFuseFile(fs, `/input.${format}`), input);
    const bytes = await readFuseFile(fs, "/input.pdf");
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.getMetadata().title, "Independent title");
    assert.equal(pdf.getMetadata().author ?? "", authored ? expected : "");
    if (authored) assert.ok(new TextDecoder().decode(bytes).includes(expected.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;")));
    pdfs.push(pdf);
  }
  assert.equal(pdfs[0]!.extractText().trim(), "Unchanged body");
  assert.equal(pdfs[1]!.extractText(), pdfs[0]!.extractText());
  assert.deepEqual(pdfs[1]!.getPages().map(page => page.getMediaBox()), pdfs[0]!.getPages().map(page => page.getMediaBox()));
  assert.deepEqual(pdfs[1]!.getPages().map(page => page.evaluateDisplayList().glyphs), pdfs[0]!.getPages().map(page => page.evaluateDisplayList().glyphs));
});
