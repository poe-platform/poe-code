import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument, dictGet } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import {docxBidiText} from "./docx-bidi.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const cases = [
  { name: "Arabic only", runs: ["مرحبا بالعالم"], painted: "ابحرم ملاعلاب" },
  { name: "mixed Arabic and Latin", runs: ["Arabic: مرحبا بالعالم"], painted: "Arabic: ابحرم ملاعلاب" },
  { name: "Latin control", runs: ["Latin marker"] },
  { name: "multiple styled runs", runs: ["Arabic: ", "مرحبا", " بالعالم", " End."], painted: "Arabic: ابحرم ملاعلاب End." },
  { name: "wrapping", runs: ["مرحبا بالعالم (123) سلام ".repeat(12).trim()], indent: true, painted: "ابحرم ملاعلاب (123) سلام ".repeat(12).trim() },
  { name: "direction controls", runs: ["Start \u2067مرحبا 123\u2069 end."], extracted: "Start مرحبا 123 end.", painted: "Start ابحرم 123 end." },
  { name: "vowel marks and ligatures", runs: ["السَّلَامُ عليكم"], painted: "السَّلَامُ مكيلع" }
];

for (const rtl of [true, false]) for (const archival of [false, true]) for (const entry of cases) {
  test(`Arabic PDF reading order uses glyph-local text: ${entry.name}, RTL=${rtl}, PDF/A=${archival}`, async () => {
    const encode = (value: string) => new TextEncoder().encode(value);
    const properties = `${rtl ? "<w:bidi/>" : ""}${entry.indent ? '<w:ind w:left="5000"/>' : ""}`;
    const runs = entry.runs.map((text, index) => `<w:r>${index % 2 ? "<w:rPr><w:b/></w:rPr>" : ""}<w:t xml:space="preserve">${text}</w:t></w:r>`).join("");
    const input = createStoredZipArchive({
      ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
      "word/document.xml": encode(`${docxDocumentPrefix}<w:p><w:pPr>${properties}</w:pPr>${runs}</w:p>${docxDocumentSuffix}`)
    });
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, "/input.docx", input);
      let stderr = "";
      const filter = archival ? 'pdf:writer_pdf_Export:{"SelectPdfVersion":{"type":"long","value":"1"}}' : "pdf";
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", filter, "/input.docx"]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
      });
      assert.equal(result.exitCode, 0, stderr);
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      const glyphs = pdf.getPage(0).evaluateDisplayList().glyphs;
      // Extract cluster replacements once, even when multiple painted glyphs
      // share ActualText. A line-wide replacement would reorder Arabic again.
      const extracted = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity})
        .flatMap(page => page.blocks.flatMap(block => block.lines.map(line => line.text))).join(" ");
      assert.equal(extracted, entry.painted ?? entry.runs.join(""));
      // Keep logical ownership assertions independent of the PDF operator
      // sequence. Marked clusters still contribute their source exactly once.
      let start = 0;
      const styles = entry.runs.map((text, index) => {
        const length = encode(text).length, style = {start, length, bold: index % 2 === 1, italic: false};
        start += length;
        return style;
      });
      const source = docxBidiText(entry.runs.join(""), styles, false, new AbortController().signal, rtl ? "rtl" : "ltr")?.line(0, start).glyphs;
      if (source) assert.equal(source.map((glyph, i) => glyph.cluster
        ? glyph.cluster === source[i - 1]?.cluster ? "" : glyph.cluster.text
        : glyph.actualText ?? glyph.unicode).join(""), entry.extracted ?? entry.runs.join(""));
      const lines = new Set(glyphs.map(glyph => glyph.baselineY));
      if (entry.indent) {
        assert.ok(lines.size > 3);
        // PDFium mistakes identical rows of page-level single-glyph objects
        // for vertical columns. Each horizontal line must stay in one form.
        const forms = pdf.cos.resolveDict(dictGet(pdf.getPage(0).getResourcesDict(), "XObject"))!;
        assert.equal(forms.entries.length, lines.size);
        for (const entry of forms.entries) {
          const form = pdf.cos.resolveDict(entry.value)!, type = dictGet(form, "Subtype");
          assert.equal(type?.kind === "name" && type.decoded, "Form");
          const resources = pdf.cos.resolveDict(dictGet(form, "Resources"))!;
          assert.ok(pdf.cos.resolveDict(dictGet(resources, "Font"))!.entries.length > 0);
        }
      }
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    } finally { await fs.destroy(); }
  });
}

for (const archival of [false, true]) test(`shaped line resources follow reordered and repeated pages, PDF/A=${archival}`, async () => {
  const encode = (value: string) => new TextEncoder().encode(value);
  const texts = ["مرحبا بالعالم", "العالم مرحبا"];
  const body = texts.map((text, index) => `<w:p><w:pPr><w:bidi/>${index ? "<w:pageBreakBefore/>" : ""}</w:pPr><w:r><w:t>${text}</w:t></w:r></w:p>`).join("");
  const input = createStoredZipArchive({
    ...Object.fromEntries(Object.entries(docxMetadata).map(([name, value]) => [name, encode(value)])),
    "word/document.xml": encode(docxDocumentPrefix + body + docxDocumentSuffix)
  });
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const options = {PageRange: "2,1,2", ...(archival ? {SelectPdfVersion: 1} : {})};
    const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", `pdf:writer_pdf_Export:${JSON.stringify(options)}`, "/input.docx"]),
      signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
      stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}
    });
    assert.equal(result.exitCode, 0, stderr);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 3);
    assert.deepEqual(pdf.getPages().map(page => {
      const glyphs = page.evaluateDisplayList().glyphs;
      if (archival) assert.ok(glyphs.every(glyph => glyph.mcid !== undefined));
      return glyphs.map(glyph => glyph.actualText ?? glyph.unicode).join("");
    }), ["ملاعلا ابحرم", "ابحرم ملاعلاب", "ملاعلا ابحرم"]);
  } finally { await fs.destroy(); }
});
