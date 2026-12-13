import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const controls = [
  {name: "12pt", size: 12, font: "Arial", top: 0, bottom: 0},
  {name: "6pt top padding", size: 12, font: "Arial", top: 6, bottom: 0},
  {name: "6pt bottom padding", size: 12, font: "Arial", top: 0, bottom: 6},
  {name: "24pt", size: 24, font: "Arial", top: 0, bottom: 0},
  {name: "Courier", size: 12, font: "Courier New", top: 0, bottom: 0}
];
function document(control = controls[0]!, before = 0, rowHeight = 0) {
  const cells = ["Table marker", "Cell control"].map(text => `<w:tc><w:tcPr><w:tcW w:w="2160" w:type="dxa"/><w:tcMar><w:top w:w="${control.top * 20}" w:type="dxa"/><w:bottom w:w="${control.bottom * 20}" w:type="dxa"/></w:tcMar><w:shd w:fill="DDEEFF"/></w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="${control.font}" w:hAnsi="${control.font}"/><w:sz w:val="${control.size * 2}"/></w:rPr>${control.font === "Courier New" ? "<w:t>One</w:t><w:br/><w:t>Two</w:t>" : `<w:t>${text}</w:t>`}</w:r></w:p></w:tc>`).join("");
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblW w:w="4320" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="2160"/><w:gridCol w:w="2160"/></w:tblGrid><w:tr>${rowHeight ? `<w:trPr><w:trHeight w:val="${rowHeight * 20}" w:hRule="exact"/></w:trPr>` : ""}${cells}</w:tr></w:tbl><w:p><w:pPr><w:spacing w:before="${before * 20}" w:after="0"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>After table</w:t></w:r></w:p><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
}
async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), original = input.slice(), files = new Map([["/input.docx", input]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args),
        signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), (route === "bytes" || route === "sync") ? ["input.docx"] : ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load((route === "bytes" || route === "sync") ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const display = pdf.getPage(0).evaluateDisplayList();
    const cells = display.paths.filter(path => path.fillColor !== undefined).flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
    assert.equal(cells.length, 2);
    const following = pdf.getPage(pdf.pageCount - 1).evaluateDisplayList().glyphs.slice(-11);
    assert.equal(following.map(glyph => glyph.unicode).join(""), "After table");
    return {pdf, cells, tableGlyphs: display.glyphs.slice(0, display.glyphs.length - (pdf.pageCount === 1 ? 11 : 0)), baseline: following[0]!.baselineY};
  } finally {await fs.destroy();}
}

// Recorded LibreOffice WASM 24.8.8 outputs give 11.30pt from the shaded
// last-row bottom to the following Arial 12pt baseline for all five controls.
// Measure relative to the bottom to leave independent row/font metrics alone.
for (const route of ["command", "file", "bytes", "sync"]) {
  for (const control of controls) it(`flows a paragraph from the DOCX table bottom: ${control.name} (${route})`, async () => {
    const actual = await convert(document(control), route);
    assert.equal(actual.pdf.pageCount, 1);
    assert.equal(actual.tableGlyphs.map(glyph => glyph.unicode).join("").replaceAll(" ", ""), control.font === "Courier New" ? "OneTwoOneTwo" : "TablemarkerCellcontrol");
    for (const cell of actual.cells) {
      assert.equal(cell.y + cell.height, 720);
      assert.ok(Math.abs(cell.y - actual.baseline - 11.30) < 0.1, `bottom-relative baseline gap: ${cell.y - actual.baseline}pt`);
    }
  });

  it(`preserves authored before-spacing without changing the DOCX table (${route})`, async () => {
    const control = await convert(document(), route), spaced = await convert(document(controls[0], 18), route);
    assert.equal(spaced.pdf.pageCount, 1);
    assert.deepEqual(spaced.cells, control.cells);
    assert.deepEqual(spaced.tableGlyphs, control.tableGlyphs);
    assert.equal(control.baseline - spaced.baseline, 18);
    assert.ok(Math.abs(spaced.cells[0]!.y - spaced.baseline - 29.30) < 0.1);
  });

  it(`fits the following paragraph at the page boundary and paginates authored separation (${route})`, async () => {
    const fitting = await convert(document(controls[0], 0, 626), route);
    assert.equal(fitting.pdf.pageCount, 1);
    assert.equal(fitting.cells[0]!.height, 626);
    assert.ok(Math.abs(fitting.cells[0]!.y - fitting.baseline - 11.30) < 0.1);
    const nextPage = await convert(document(controls[0], 12, 626), route);
    assert.equal(nextPage.pdf.pageCount, 2);
    assert.deepEqual(nextPage.cells, fitting.cells);
    assert.deepEqual(nextPage.tableGlyphs, fitting.tableGlyphs);
    assert.ok(!nextPage.pdf.getPage(0).extractText().includes("After table"));
    assert.ok(Math.abs(nextPage.baseline - (720 - 11.30)) < 0.1);
  });
}
