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
  assert.deepEqual([...files.keys()], [`/unrelated-filename.${extension}`, "/output/unrelated-filename.pdf"]);
  return PdfDocument.load(files.get("/output/unrelated-filename.pdf")!);
}

for (const group of ["populated", "unicode", "empty", "expanded-odt"]) {
  it(`synchronous Word PDF preserves the recorded ${group} subject`, () => {
    const sample = reference.cases.find(sample => sample.id === `pdf-range-metadata-${group}-default-wasm-font`)!;
    const extension = group === "expanded-odt" ? "odt" : "docx";
    const name = group === "expanded-odt" ? "populated" : group;
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-range-metadata/${name}.${extension}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const pdf = convert(input, extension);
    assert.equal(pdf.getMetadata().subject ?? "", sample.metadata.subject);
    assert.equal(pdf.getMetadata().title ?? "", sample.metadata.title);
    assert.equal(pdf.getMetadata().author ?? "", sample.metadata.author);
    // Buffered ODT pagination is independent of subject import.
    if (extension === "docx") assert.equal(pdf.pageCount, sample.pages);
    assert.equal(pdf.extractText().split(/\s+/u).join(" ").trim(), sample.texts.join(" ").split(/\s+/u).join(" ").trim());
  });
}

for (const extension of ["docx", "odt"]) {
  it(`synchronous ${extension} subjects resolve namespaces and XML entities without changing other properties or pages`, () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-range-metadata/populated.${extension}`, import.meta.url)));
    const entries = readZipArchiveEntries(input);
    const metadataPath = extension === "docx" ? "docProps/core.xml" : "meta.xml";
    const dc = "http://purl.org/dc/elements/1.1/";
    const encode = (subject?: string) => {
      const property = subject === undefined ? "" : `<alias:subject xmlns:alias="${dc}">${subject}</alias:subject>`;
      const properties = `<wrong:subject xmlns:wrong="urn:wrong">Ignore this</wrong:subject><dc:title>Range title</dc:title><dc:creator>Ada Author</dc:creator><meta:initial-creator>Ada Author</meta:initial-creator><cp:keywords>alpha, beta</cp:keywords>${property}`;
      const namespaces = `xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties" xmlns:dc="${dc}" xmlns:meta="urn:oasis:names:tc:opendocument:xmlns:meta:1.0"`;
      return new TextEncoder().encode(extension === "docx"
        ? `<cp:coreProperties ${namespaces}>${properties}</cp:coreProperties>`
        : `<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ${namespaces}><office:meta>${properties}</office:meta></office:document-meta>`);
    };
    entries.set(metadataPath, encode());
    const baseline = convert(createStoredZipArchive(Object.fromEntries(entries)), extension);
    const {subject: baselineSubject, ...baselineMetadata} = baseline.getMetadata();
    assert.equal(baselineSubject ?? "", "");
    for (const [xml, expected] of [[undefined, ""], ["", ""], [" Café &lt;summary&gt; &amp; &#128640; &amp;amp; <![CDATA[<raw>&amp;]]> ", " Café <summary> & 🚀 &amp; <raw>&amp; "], ["é".repeat(8200), "é".repeat(8200)]]) {
      entries.set(metadataPath, encode(xml));
      const pdf = convert(createStoredZipArchive(Object.fromEntries(entries)), extension);
      const {subject, ...metadata} = pdf.getMetadata();
      assert.equal(subject ?? "", expected);
      assert.deepEqual(metadata, baselineMetadata);
      assert.equal(pdf.pageCount, baseline.pageCount);
      for (let page = 0; page < pdf.pageCount; page++) {
        assert.equal(pdf.getPage(page).extractText(), baseline.getPage(page).extractText());
        assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), baseline.getPage(page).evaluateDisplayList());
      }
    }
    entries.delete(metadataPath);
    assert.equal(convert(createStoredZipArchive(Object.fromEntries(entries)), extension).getMetadata().subject ?? "", "");
  });
}
