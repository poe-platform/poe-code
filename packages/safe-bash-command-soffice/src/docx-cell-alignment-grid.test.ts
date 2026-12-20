import assert from "node:assert/strict";
import {createHash} from "node:crypto";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";
import measurements from "./fixtures/docx-cell-alignment-grid/metrics.json" with {type: "json"};

// Recorded actual LibreOffice WASM 2.7.2 exports: explicit 12pt fonts, zero
// padding, direct alignment and 192/192.1pt cells. No live reference in tests.
for (const sample of measurements)
it(`aligns the cell on Writer's twip grid: ${sample.name}`, async () => {
  const input = new Uint8Array(await readFile(new URL(`./fixtures/docx-cell-alignment-grid/${sample.name}.docx`, import.meta.url)));
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const result = await createSofficeCommand().execute({fs, cwd: "/", env: {}, command: "soffice",
      ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
      stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.equal(createHash("sha256").update(input).digest("hex"), sample.sha256);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    const pdf = PdfDocument.load(await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    const page = pdf.getPage(0), {glyphs} = page.evaluateDisplayList();
    assert.deepEqual([page.width, page.height], sample.page);
    assert.equal(glyphs.map(g => g.unicode).join(""), sample.text);
    for (const [index, glyph] of glyphs.entries()) {
      assert.equal(glyph.fontName.replaceAll("-", ""), sample.font.replaceAll("-", ""));
      assert.equal(glyph.fontSize, sample.size);
      assert.ok(Math.abs(glyph.matrix[4] - glyphs[0]!.matrix[4] - sample.paintOffsets[index]!) < 0.0001, "paint advances");
      assert.deepEqual([glyph.color.r, glyph.color.g, glyph.color.b].map(value => Math.round(value * 255)),
        [sample.color >> 16, sample.color >> 8 & 255, sample.color & 255]);
      assert.ok(Math.abs(page.height - glyph.baselineY - sample.origin[1]!) < 0.0001, "baseline");
    }
    assert.ok(Math.abs(glyphs[0]!.matrix[4] - sample.origin[0]!) < 0.0001, `x=${glyphs[0]!.matrix[4]}, expected ${sample.origin[0]}`);
    // The buffered route shares the layout contract; keep one wrapper check.
    if (sample.name === "table-aligned-grid-Arial-right-w192") {
      const files = new Map([["/input.docx", input]]);
      assert.equal(runSofficeCliSync(args, files).exitCode, 0);
      const syncGlyphs = PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList().glyphs;
      assert.deepEqual(syncGlyphs.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]),
        glyphs.map(g => [g.unicode, g.matrix, g.fontName, g.fontSize]));
      assert.deepEqual(files.get("/input.docx"), original);
    }
  } finally {await fs.destroy();}
});


it("translates styled cell lines without changing their paint or run boundaries", () => {
  const displays = [];
  for (const alignment of ["left", "center", "right"]) {
    const run = (text: string, family: string, color: string, extra = "") => `<w:r><w:rPr><w:rFonts w:ascii="${family}"/><w:sz w:val="24"/><w:color w:val="${color}"/>${extra}</w:rPr><w:t>${text}</w:t></w:r>`;
    const input = createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblCellMar><w:left w:w="0"/><w:right w:w="0"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="3840"/></w:tblGrid><w:tr><w:tc><w:p><w:pPr><w:jc w:val="${alignment}"/></w:pPr>${run("1", "Arial", "FF0000")}${run("1", "Arial", "0000FF")}${run("Cell", "Times New Roman", "008800", "<w:b/>")}${run("Cell", "Courier New", "000000")}</w:p></w:tc></w:tr></w:tbl></w:body></w:document>`)});
    const original = input.slice(), files = new Map([["/input.docx", input]]);
    assert.equal(runSofficeCliSync(["--convert-to", "pdf", "/input.docx"], files).exitCode, 0);
    assert.deepEqual(files.get("/input.docx"), original);
    displays.push(PdfDocument.load(files.get("/input.pdf")!).getPage(0).evaluateDisplayList());
  }
  const control = displays[0]!;
  assert.equal(control.glyphs.map(g => g.unicode).join(""), "11CellCell");
  assert.notDeepEqual(control.glyphs[0]!.color, control.glyphs[1]!.color);
  assert.equal(new Set(control.glyphs.map(g => g.fontName)).size, 3);
  for (const display of displays.slice(1)) {
    assert.deepEqual(display.paths, control.paths);
    const shift = display.glyphs[0]!.matrix[4] - control.glyphs[0]!.matrix[4];
    assert.ok(shift > 0);
    for (const [index, glyph] of display.glyphs.entries()) {
      const before = control.glyphs[index]!;
      assert.deepEqual([glyph.unicode, glyph.fontName, glyph.fontSize, glyph.color, glyph.baselineY],
        [before.unicode, before.fontName, before.fontSize, before.color, before.baselineY]);
      assert.ok(Math.abs(glyph.advanceWidth - before.advanceWidth) < 1e-9);
      assert.ok(Math.abs(glyph.matrix[4] - before.matrix[4] - shift) < 1e-9);
    }
  }
});
