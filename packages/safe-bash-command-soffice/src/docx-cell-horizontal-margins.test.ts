import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    let stderr = "";
    const files = new Map([["/input.docx", input]]);
    const result = route === "sync" ? runSofficeCliSync(["--headless", "--convert-to", "pdf", "/input.docx"], files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--headless", "--convert-to", "pdf", "/input.docx"]), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
    assert.equal(result.exitCode, 0, stderr);
    assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
    const pdf = PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    return Array.from({length: pdf.pageCount}, (_, index) => pdf.getPage(index).evaluateDisplayList());
  } finally {await fs.destroy();}
}

for (const route of ["command", "sync"]) {
  const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
  const paragraph = (text: string) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
  const margins = (left?: number, right?: number) => `${left === undefined ? "" : `<w:left w:w="${left}"/>`}${right === undefined ? "" : `<w:right w:w="${right}"/>`}`;
  async function table(tableMargins = "", cellMargins = "", styleMargins = "") {
    const input = createStoredZipArchive({
      "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblCellMar>${tableMargins}</w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2160"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:shd w:fill="FFFFFF"/><w:tcMar>${cellMargins}</w:tcMar></w:tcPr>${paragraph("WWWWWWWWit")}</w:tc></w:tr></w:tbl>${paragraph("After table")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
      "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:style w:type="table" w:default="1" w:styleId="NormalTable"><w:tblPr><w:tblCellMar>${styleMargins}</w:tblCellMar></w:tblPr></w:style></w:styles>`)
    });
    const pages = await convert(input, route);
    assert.equal(pages.length, 1);
    assert.equal(pages[0]!.glyphs.map(g => g.unicode).join(""), "WWWWWWWWitAfter table");
    return {glyphs: pages[0]!.glyphs.map(({unicode, matrix, baselineY, fontName, fontSize}) => ({unicode, matrix, baselineY, fontName, fontSize})), paths: pages[0]!.paths};
  }

  it(`uses Writer's 108-twip default for placement and both sides of the usable width (${route})`, async () => {
    const control = await table(margins(108, 108));
    assert.equal(new Set(control.glyphs.slice(0, 10).map(g => g.baselineY)).size, 1);
    for (const edges of ["", margins(108), margins(undefined, 108)]) {
      const actual = await table(edges);
      assert.deepEqual(actual, control);
    }
    const zero = await table(margins(0, 0));
    assert.ok(Math.abs(control.glyphs[0]!.matrix[4] - zero.glyphs[0]!.matrix[4] - 5.4) < 0.002);
    assert.deepEqual(zero.paths, control.paths);
    for (const edges of [margins(120, 120), margins(132, 108), margins(108, 132)]) {
      const wrapped = await table(edges);
      assert.equal(new Set(wrapped.glyphs.slice(0, 10).map(g => g.baselineY)).size, 2);
      assert.ok(Math.abs(control.glyphs[10]!.baselineY - wrapped.glyphs[10]!.baselineY - 13.8) < 0.002);
    }
  });

  it(`resolves style, table and per-cell margins once, retaining authored zero and asymmetric values (${route})`, async () => {
    for (const [left, right] of [[0, 0], [108, 108], [120, 120], [0, 240]]) {
      const expected = await table(margins(left, right));
      assert.deepEqual(await table("", "", margins(left, right)), expected);
      assert.deepEqual(await table(margins(left, right), "", margins(400, 400)), expected);
      assert.deepEqual(await table(margins(400, right), margins(left), margins(600, 600)), expected);
      assert.deepEqual(await table(margins(left, 400), margins(undefined, right)), expected);
    }
  });
}
