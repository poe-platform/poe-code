import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand } from "./index.js";

for (const kind of ["odt-bottom-lines", "docx-bottom-lines", "docx-bottom-no-widow"]) {
  for (const count of [9, 10, 11]) it(`fits the last body line (${kind}, ${count})`, async () => {
    const extension = kind.startsWith("odt") ? "odt" : "docx";
    const input = readFileSync(new URL(`./fixtures/body-bottom/${kind}-${count}.${extension}`, import.meta.url));
    const fs = createMemoryFuseFileSystem();
    try {
      await writeFuseFile(fs, `/input.${extension}`, input);
      const result = await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
        ...createCommandArguments(["--headless", "--convert-to", "pdf", `/input.${extension}`]),
        signal: new AbortController().signal, stdin: toByteSource(""), stdout: {async write() {}},
        stderr: {async write(bytes) { assert.fail(new TextDecoder().decode(bytes)); }}
      });
      assert.equal(result.exitCode, 0);
      assert.deepEqual(await readFuseFile(fs, `/input.${extension}`), new Uint8Array(input));
      const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
      const expected = count <= 10 ? [count] : kind === "docx-bottom-lines" ? [9, 2] : [10, 1];
      assert.equal(pdf.pageCount, expected.length);
      let line = 1;
      for (const [index, count] of expected.entries()) {
        const page = pdf.getPage(index);
        assert.equal(page.width, 360); assert.equal(page.height, 216);
        const glyphs = page.evaluateDisplayList().glyphs;
        const baselines = [...new Set(glyphs.map(glyph => glyph.baselineY))];
        assert.equal(baselines.length, count);
        for (const [index, baseline] of baselines.entries()) {
          assert.ok(Math.abs(baseline - (216 - 47.25 - index * 13.8)) < 0.002, `baseline ${baseline}`);
          const row = glyphs.filter(glyph => glyph.baselineY === baseline);
          assert.equal(row.map(glyph => glyph.unicode).join(""), `Column line ${String(line++).padStart(2, "0")}`);
          assert.ok(row.every(glyph => glyph.fontSize === 12));
          // DOCX body text retains its 0.1pt paint-origin offset.
          assert.ok(Math.abs(row[0]!.matrix[4] - (extension === "docx" ? 36.1 : 36)) < 0.002);
        }
      }
    } finally { await fs.destroy(); }
  });
}

const paragraph = (lines: string[], properties = '<w:widowControl w:val="0"/>', spacing = 'w:line="240" w:lineRule="auto"', size = 24) =>
  `<w:p><w:pPr>${properties}<w:spacing w:before="0" w:after="0" ${spacing}/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial"/><w:sz w:val="${size}"/></w:rPr>${lines.map(line => `<w:t>${line}</w:t>`).join("<w:br/>")}</w:r></w:p>`;
async function generated(body: string, height: number, styles = "") {
  const {createStoredZipArchive, runSofficeCli} = await import("./index.js");
  const encode = (value: string) => new TextEncoder().encode(value);
  const files = new Map([["/input.docx", createStoredZipArchive({
    "word/document.xml": encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body>${body}<w:sectPr><w:pgSz w:w="7200" w:h="${Math.round(height * 20)}"/><w:pgMar w:top="720" w:bottom="720" w:left="720" w:right="720"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">${styles}</w:styles>`)
  })]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.docx"], files);
  assert.equal(result.exitCode, 0, result.stderr);
  const pdf = PdfDocument.load(files.get("/input.pdf")!);
  return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList().glyphs);
}

// Recorded native LibreOffice 26.8.0.3 controls: only the -0.5pt cases split AB/C.
// These page heights are control inputs, not an assumed font descent threshold.
for (const [rule, line, baseline, pitch, controlHeight] of [
  ["auto", 240, 47.25, 13.8, 113.85], ["exact", 280, 47.2, 14, 114.2], ["atLeast", 400, 53.45, 20, 132.45]
] as const) for (const delta of [-0.5, -0.05, 0, 0.05]) it(`checks the current line's lower extent (${rule}, ${delta})`, async () => {
  const height = controlHeight + delta;
  const pages = await generated(paragraph(["A", "B", "C"], undefined, `w:line="${line}" w:lineRule="${rule}"`), height);
  assert.deepEqual(pages.map(page => page.map(glyph => glyph.unicode).join("")), delta === -0.5 ? ["AB", "C"] : ["ABC"]);
  // DOCX page dimensions are rounded to hundredths of a millimeter.
  const pageHeight = Math.round(height * 2540 / 72) * 72 / 2540;
  for (const page of pages) for (const [index, glyph] of page.entries()) {
    assert.ok(Math.abs(glyph.baselineY - (pageHeight - baseline - index * pitch)) < 0.002);
    assert.equal(glyph.fontSize, 12);
    assert.ok(glyph.bbox[1] >= 36 - 0.002);
  }
});

for (const rule of ["auto", "exact"] as const) it(`moves tall inline text before it clips the body bottom (${rule})`, async () => {
  const filler = paragraph(Array(9).fill("A"));
  const tall = paragraph(["Tall"], undefined, `w:line="276" w:lineRule="${rule}"`, 96);
  const pages = await generated(filler + tall, 216);
  assert.equal(pages.length, 2);
  assert.equal(pages[0]!.map(glyph => glyph.unicode).join(""), "A".repeat(9));
  assert.equal(pages[1]!.map(glyph => glyph.unicode).join(""), "Tall");
  assert.ok(pages[1]!.every(glyph => glyph.fontSize === 48 && glyph.bbox[1] >= 36));
});

for (const value of ["0", "false", "off", "1", "true", "on"]) it(`inherits widow control from paragraph styles (${value})`, async () => {
  const disabled = ["0", "false", "off"].includes(value);
  const lines = Array.from({length: 11}, (_, index) => String.fromCharCode(65 + index));
  const styles = `<w:style w:type="paragraph" w:styleId="Base"><w:pPr><w:widowControl w:val="${value}"/></w:pPr></w:style><w:style w:type="paragraph" w:styleId="Child"><w:basedOn w:val="Base"/></w:style>`;
  const pages = await generated(paragraph(lines, '<w:pStyle w:val="Child"/>'), 216, styles);
  assert.deepEqual(pages.map(page => page.map(glyph => glyph.unicode).join("")), disabled ? ["ABCDEFGHIJ", "K"] : ["ABCDEFGHI", "JK"]);
});

it("moves the first two lines together when only one fits below an earlier paragraph", async () => {
  const pages = await generated(paragraph(Array(9).fill("A")) + paragraph(["B", "C", "D"], ""), 216);
  assert.deepEqual(pages.map(page => page.map(glyph => glyph.unicode).join("")), ["A".repeat(9), "BCD"]);
});

it("lets an oversized widow pair split without emitting a blank page", async () => {
  const pages = await generated(paragraph(["A", "B"], "", 'w:line="2000" w:lineRule="atLeast"'), 216);
  assert.deepEqual(pages.map(page => page.map(glyph => glyph.unicode).join("")), ["A", "B"]);
});

it("keeps a three-line paragraph together when a 1+2 split would orphan its first line", async () => {
  const pages = await generated(paragraph(Array(8).fill("A")) + paragraph(["B", "C", "D"], ""), 216);
  assert.deepEqual(pages.map(page => page.map(glyph => glyph.unicode).join("")), ["A".repeat(8), "BCD"]);
});

it("keeps a heading with the widow-protected start of the following paragraph", async () => {
  const pages = await generated(paragraph(Array(8).fill("A")) + paragraph(["H"], "<w:keepNext/>") + paragraph(["B", "C", "D"], ""), 216);
  assert.deepEqual(pages.map(page => page.map(glyph => glyph.unicode).join("")), ["A".repeat(8), "HBCD"]);
});
