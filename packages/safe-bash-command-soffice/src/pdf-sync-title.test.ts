import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, readZipArchiveEntries, runSofficeCliSync } from "./index.js";
import reference from "./fixtures/pdf-range-metadata/reference.json" with { type: "json" };

function convert(input: Uint8Array, extension: string) {
  const original = input.slice();
  const files = new Map([[`/unrelated-filename.${extension}`, input]]);
  const result = runSofficeCliSync(["--headless", "--convert-to", "pdf:writer_pdf_Export:{}", "--outdir", "/output", `/unrelated-filename.${extension}`], files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(input, original);
  assert.deepEqual(files.get(`/unrelated-filename.${extension}`), original);
  return PdfDocument.load(files.get("/output/unrelated-filename.pdf")!);
}

for (const group of ["populated", "unicode", "empty", "expanded-odt"]) {
  it(`synchronous Word PDF preserves the recorded ${group} title`, () => {
    const sample = reference.cases.find(sample => sample.id === `pdf-range-metadata-${group}-default-wasm-font`)!;
    const extension = group === "expanded-odt" ? "odt" : "docx";
    const name = group === "expanded-odt" ? "populated" : group;
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-range-metadata/${name}.${extension}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const pdf = convert(input, extension);
    assert.equal(pdf.getMetadata().title ?? "", sample.metadata.title);
    // Buffered ODT pagination is independent of title import.
    if (extension === "docx") assert.equal(pdf.pageCount, sample.pages);
    assert.equal(pdf.extractText().split(/\s+/u).join(" ").trim(), sample.texts.join(" ").split(/\s+/u).join(" ").trim());
  });
}

for (const extension of ["docx", "odt"]) {
  it(`synchronous ${extension} titles resolve namespaces and XML entities without changing page content`, () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-range-metadata/populated.${extension}`, import.meta.url)));
    const entries = readZipArchiveEntries(input);
    const baseline = convert(input, extension);
    const metadataPath = extension === "docx" ? "docProps/core.xml" : "meta.xml";
    for (const title of [undefined, "", "R&#233;sum&#233; &amp; &#x4E2D;&#x6587; &#128640;"]) {
      const property = title === undefined ? "" : `<alias:title xmlns:alias="http://purl.org/dc/elements/1.1/">${title}</alias:title>`;
      entries.set(metadataPath, new TextEncoder().encode(extension === "docx"
        ? `<cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"><wrong:title xmlns:wrong="urn:wrong">Ignore this</wrong:title>${property}</cp:coreProperties>`
        : `<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0"><office:meta><wrong:title xmlns:wrong="urn:wrong">Ignore this</wrong:title>${property}</office:meta></office:document-meta>`));
      const pdf = convert(createStoredZipArchive(Object.fromEntries(entries)), extension);
      assert.equal(pdf.getMetadata().title ?? "", title ? "Résumé & 中文 🚀" : "");
      assert.equal(pdf.pageCount, baseline.pageCount);
      for (let page = 0; page < pdf.pageCount; page++) {
        assert.equal(pdf.getPage(page).extractText(), baseline.getPage(page).extractText());
        assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), baseline.getPage(page).evaluateDisplayList());
      }
    }
    entries.delete(metadataPath);
    assert.equal(convert(createStoredZipArchive(Object.fromEntries(entries)), extension).getMetadata().title ?? "", "");
  });

  it(`synchronous ${extension} rejects malformed title metadata before replacing the destination`, () => {
    const entries = readZipArchiveEntries(new Uint8Array(readFileSync(new URL(`./fixtures/pdf-range-metadata/populated.${extension}`, import.meta.url))));
    entries.set(extension === "docx" ? "docProps/core.xml" : "meta.xml", new TextEncoder().encode("<incomplete"));
    const input = createStoredZipArchive(Object.fromEntries(entries)), original = input.slice();
    const sentinel = new TextEncoder().encode("Existing PDF");
    const files = new Map([[`/input.${extension}`, input], ["/input.pdf", sentinel]]);
    const result = runSofficeCliSync(["--convert-to", "pdf", `/input.${extension}`], files);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /XML/);
    assert.deepEqual(files.get("/input.pdf"), sentinel);
    assert.deepEqual(files.get(`/input.${extension}`), original);
  });
}
