import assert from "node:assert/strict";
import { test } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createStoredZipArchive, runSofficeCli } from "../src/commands/soffice/index.js";

test("bundled Soffice imports Writer heading spacing and preserves an explicit zero", async () => {
  for (const before of [undefined, 0]) {
    const paragraph = (text: string, heading = false) => `<w:p><w:pPr>${heading ? '<w:pStyle w:val="Imported"/>' : ""}<w:spacing ${heading && before === undefined ? "" : 'w:before="0"'} w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="24"/><w:b w:val="${Number(heading)}"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
    const input = createStoredZipArchive({
      "word/styles.xml": new TextEncoder().encode('<w:styles xmlns:w="w"><w:style w:type="paragraph" w:styleId="Imported"><w:name w:val="heading 1"/></w:style></w:styles>'),
      "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="w"><w:body>${paragraph("First")}${paragraph("Target", true)}${paragraph("Last")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1440" w:right="1440"/></w:sectPr></w:body></w:document>`)
    });
    const files = new Map([["/input.docx", input]]);
    const result = await runSofficeCli(["--headless", "--convert-to", "pdf", "/input.docx"], files);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stderr, "");
    assert.deepEqual(files.get("/input.docx"), input);
    const pdf = PdfDocument.load(files.get("/input.pdf")!), page = pdf.getPage(0), glyphs = page.evaluateDisplayList().glyphs;
    assert.equal(pdf.pageCount, 1);
    assert.equal(glyphs.map(g => g.unicode).join(""), "FirstTargetLast");
    const gap = before === undefined ? 12 : 0;
    for (const [index, expected] of [[0, 83.25], [5, 97.05 + gap], [11, 110.85 + gap]] as const)
      assert.ok(Math.abs(page.height - glyphs[index]!.baselineY - expected) < 0.002,
        `baseline ${index}: ${page.height - glyphs[index]!.baselineY}, expected ${expected}`);
  }
});
