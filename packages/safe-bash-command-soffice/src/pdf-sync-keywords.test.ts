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
  it(`synchronous Word PDF preserves the recorded ${group} keywords`, () => {
    const sample = reference.cases.find(sample => sample.id === `pdf-range-metadata-${group}-default-wasm-font`)!;
    const extension = group === "expanded-odt" ? "odt" : "docx";
    const name = group === "expanded-odt" ? "populated" : group;
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-range-metadata/${name}.${extension}`, import.meta.url)));
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
    const pdf = convert(input, extension);
    for (const field of ["keywords", "title", "author", "subject"] as const) assert.equal(pdf.getMetadata()[field] ?? "", sample.metadata[field]);
    // Buffered ODT pagination is independent of keyword import.
    if (extension === "docx") assert.equal(pdf.pageCount, sample.pages);
    assert.equal(pdf.extractText().split(/\s+/u).join(" ").trim(), sample.texts.join(" ").split(/\s+/u).join(" ").trim());
  });
}

for (const extension of ["docx", "odt"]) {
  it(`synchronous ${extension} keywords preserve normalization and XML text without changing other properties or pages`, () => {
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-range-metadata/populated.${extension}`, import.meta.url)));
    const entries = readZipArchiveEntries(input);
    const metadataPath = extension === "docx" ? "docProps/core.xml" : "meta.xml";
    const core = "http://schemas.openxmlformats.org/package/2006/metadata/core-properties";
    const meta = "urn:oasis:names:tc:opendocument:xmlns:meta:1.0";
    const propertyName = extension === "docx" ? "keywords" : "keyword";
    const encode = (values: string[]) => {
      const properties = `<wrong:${propertyName} xmlns:wrong="urn:wrong">Ignore this</wrong:${propertyName}><dc:title>Range title</dc:title><dc:creator>Ada Author</dc:creator><meta:initial-creator>Ada Author</meta:initial-creator><dc:subject>Range subject</dc:subject>` + values.map(value => `<alias:${propertyName} xmlns:alias="${extension === "docx" ? core : meta}">${value}</alias:${propertyName}>`).join("");
      const namespaces = `xmlns:cp="${core}" xmlns:dc="http://purl.org/dc/elements/1.1/" xmlns:meta="${meta}"`;
      return new TextEncoder().encode(extension === "docx"
        ? `<cp:coreProperties ${namespaces}>${properties}</cp:coreProperties>`
        : `<office:document-meta xmlns:office="urn:oasis:names:tc:opendocument:xmlns:office:1.0" ${namespaces}><office:meta>${properties}</office:meta></office:document-meta>`);
    };
    entries.set(metadataPath, encode([]));
    const baseline = convert(createStoredZipArchive(Object.fromEntries(entries)), extension);
    const {keywords: baselineKeywords, ...baselineMetadata} = baseline.getMetadata();
    assert.equal(baselineKeywords ?? "", "");
    const cases: [string[], string][] = [
      [[], ""], [[""], ""], [["café, résumé"], "café, résumé"],
      [["alpha ;,:&#9;beta"], extension === "docx" ? "alpha, beta" : "alpha ;,:\tbeta"],
      [[" alpha:beta; "], extension === "docx" ? ", alpha, beta, " : " alpha:beta; "],
      [["alpha&#10;beta&#160;gamma"], "alpha\nbeta\u00a0gamma"],
      [["café &amp; &lt;review&gt; &#128640; &amp;amp; <![CDATA[<raw>&amp;]]>"], extension === "docx" ? "café, &, <review>, 🚀, &amp, <raw>&amp, " : "café & <review> 🚀 &amp; <raw>&amp;"],
      [["é".repeat(8200)], "é".repeat(8200)],
      [["alpha", "beta"], extension === "docx" ? "alpha" : "alpha, beta"],
      [["", "beta", ""], extension === "docx" ? "" : ", beta, "]
    ];
    for (const [xml, expected] of cases) {
      entries.set(metadataPath, encode(xml));
      const pdf = convert(createStoredZipArchive(Object.fromEntries(entries)), extension);
      const {keywords, ...metadata} = pdf.getMetadata();
      assert.equal(keywords ?? "", expected);
      assert.deepEqual(metadata, baselineMetadata);
      assert.equal(pdf.pageCount, baseline.pageCount);
      for (let page = 0; page < pdf.pageCount; page++) {
        assert.equal(pdf.getPage(page).extractText(), baseline.getPage(page).extractText());
        assert.deepEqual(pdf.getPage(page).evaluateDisplayList(), baseline.getPage(page).evaluateDisplayList());
      }
    }
    entries.delete(metadataPath);
    assert.equal(convert(createStoredZipArchive(Object.fromEntries(entries)), extension).getMetadata().keywords ?? "", "");
  });
}
