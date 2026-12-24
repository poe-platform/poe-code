import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, runSofficeCliSync } from "./index.js";
import { applyPdfFilter, pdfPageIndices } from "./pdf-filter.js";
import reference from "./fixtures/pdf-range-metadata/reference.json" with { type: "json" };

const fields = ["title", "author", "subject", "keywords"] as const;

function properties(pdf: PdfDocument) {
  const metadata = pdf.getMetadata();
  return Object.fromEntries(fields.map(field => [field, metadata[field] ?? ""]));
}

function xmp(pdf: PdfDocument) {
  const catalog = pdf.cos.resolveDict(pdf.cos.rootRef)!;
  const stream = pdf.cos.resolve(dictGet(catalog, "Metadata"));
  return stream?.kind === "stream" ? new TextDecoder().decode(stream.rawBytes) : "";
}

// Compact results and unchanged inputs recorded with actual LibreOffice WASM 2.7.2.
// Buffered Word property import is separate: page copying must retain what it receives.
for (const group of ["populated", "unicode", "empty", "expanded-odt", "expanded-pdfa"]) {
  it(`retains recorded ${group} metadata across retained and buffered page selection`, async () => {
    const samples = reference.cases.filter(sample => sample.id.startsWith(`pdf-range-metadata-${group}-`));
    const extension = group === "expanded-odt" ? "odt" : "docx";
    const name = group.startsWith("expanded-") ? "populated" : group;
    const input = new Uint8Array(readFileSync(new URL(`./fixtures/pdf-range-metadata/${name}.${extension}`, import.meta.url)));
    const fs = createMemoryFuseFileSystem(), inputPath = `/unrelated-filename.${extension}`;
    await writeFuseFile(fs, inputPath, input);
    let baseline: PdfDocument | undefined;
    let baselineBytes: Uint8Array | undefined;
    try {
      for (const sample of samples) {
        assert.equal(createHash("sha256").update(input).digest("hex"), sample.inputSHA256);
        const filter = JSON.stringify(Object.fromEntries(Object.entries(sample.options).map(([key, value]) =>
          [key, {type: key === "PageRange" ? "string" : "long", value}])));
        const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
          ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${filter}`, inputPath]),
          signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
          stderr: {async write(bytes) {assert.fail(new TextDecoder().decode(bytes));}}});
        assert.equal(result.exitCode, 0);
        assert.deepEqual(await readFuseFile(fs, inputPath), input);
        const bytes = await readFuseFile(fs, "/unrelated-filename.pdf"), pdf = PdfDocument.load(bytes);
        baseline ??= pdf;
        baselineBytes ??= bytes;
        const range = "PageRange" in sample.options ? sample.options.PageRange : undefined;
        const selected = range ? pdfPageIndices(range, baseline.pageCount) : [0, 1, 2];
        for (const [route, actual] of [["retained", pdf], ["buffered", PdfDocument.load(applyPdfFilter(baselineBytes, filter))]] as const) {
          assert.deepEqual(properties(actual), Object.fromEntries(fields.map(field => [field, sample.metadata[field]])), `${sample.id}: ${route}`);
          assert.deepEqual(actual.getMetadata(), baseline.getMetadata(), `${route} retains all existing Info fields`);
          assert.equal(actual.pageCount, sample.pages);
          for (const [index, sourceIndex] of selected.entries()) {
            assert.equal(actual.getPage(index).extractText().trim(), sample.texts[index]!.trim());
            assert.deepEqual(actual.getPage(index).getMediaBox(), baseline.getPage(sourceIndex).getMediaBox());
            const display = actual.getPage(index).evaluateDisplayList(), original = baseline.getPage(sourceIndex).evaluateDisplayList();
            const glyphs = (page: typeof display) => page.glyphs.map(({unicode, bbox, fontSize, fontName}) => ({unicode, bbox, fontSize, fontName}));
            assert.deepEqual(glyphs(display), glyphs(original));
            assert.deepEqual(display.paths, original.paths);
          }
          if (group === "expanded-pdfa") {
            assert.ok(xmp(actual).includes('pdfaid:part="1"') || xmp(actual).includes("<pdfaid:part>1</pdfaid:part>"));
            for (const field of fields) {
              assert.ok(sample.xmp.includes(sample.metadata[field]));
              assert.ok(xmp(actual).includes(sample.metadata[field]), `${route} XMP ${field}`);
            }
          }
        }
      }
    } finally {await fs.destroy();}
  });
}

it("synchronous Word page selection retains its existing document metadata", () => {
  const input = readFileSync(new URL("./fixtures/pdf-range-metadata/populated.docx", import.meta.url));
  const files = new Map<string, Uint8Array>([["/input.docx", input]]);
  assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 0);
  const baseline = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(baseline.pageCount, 3);
  assert.equal(runSofficeCliSync(["--convert-to", 'pdf:writer_pdf_Export:{"PageRange":{"type":"string","value":"3,1"}}', "/input.docx"], files).exitCode, 0);
  const selected = PdfDocument.load(files.get("/input.pdf")!);
  assert.equal(selected.pageCount, 2);
  assert.deepEqual(selected.getMetadata(), baseline.getMetadata());
  assert.deepEqual(files.get("/input.docx"), input);
});
