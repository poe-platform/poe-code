import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive } from "./index.js";
import { docxDocumentPrefix, docxDocumentSuffix, docxMetadata } from "./docx-parts.js";

const cases = [
  { name: "Arabic only", runs: ["مرحبا بالعالم"] },
  { name: "mixed Arabic and Latin", runs: ["Arabic: مرحبا بالعالم"] },
  { name: "Latin control", runs: ["Latin marker"] },
  { name: "multiple styled runs", runs: ["Arabic: ", "مرحبا", " بالعالم", " End."] },
  { name: "wrapping", runs: ["مرحبا بالعالم (123) سلام ".repeat(12).trim()], indent: true },
  { name: "direction controls", runs: ["Start \u2067مرحبا 123\u2069 end."] },
  { name: "vowel marks and ligatures", runs: ["السَّلَامُ عليكم"] }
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
      // Logical ToUnicode entries and glyph-local replacements must carry the
      // text once. A line-wide ActualText span makes PDFium reorder it again.
      const text = glyphs.map(glyph => glyph.actualText ?? glyph.unicode).join("");
      if (entry.indent) {
        assert.equal(text.split(" ").join(""), entry.runs.join("").split(" ").join(""));
        const lines = pdf.extractPages({mode: "raw", wordBreakThreshold: Infinity}).flatMap(page => page.blocks.flatMap(block => block.lines));
        assert.equal(lines.map(line => line.text).join(" "), entry.runs.join(""));
      } else assert.equal(text, entry.runs.join(""));
      const lines = new Set(glyphs.map(glyph => glyph.baselineY));
      if (entry.indent) assert.ok(lines.size > 3);
      assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    } finally { await fs.destroy(); }
  });
}
