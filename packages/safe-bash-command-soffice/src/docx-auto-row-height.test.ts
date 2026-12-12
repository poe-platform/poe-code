import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const paragraph = (text: string) => `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
function document(top = 0, bottom = 0, rowProperties = "", rows = 1) {
  const row = `<w:tr><w:trPr>${rowProperties}</w:trPr>${["Table marker", "Cell control"].map(text => `<w:tc><w:tcPr><w:tcMar><w:top w:w="${top * 20}" w:type="dxa"/><w:bottom w:w="${bottom * 20}" w:type="dxa"/></w:tcMar><w:shd w:fill="DDEEFF"/></w:tcPr>${paragraph(text)}</w:tc>`).join("")}</w:tr>`;
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblGrid><w:gridCol w:w="2160"/><w:gridCol w:w="2160"/></w:tblGrid>${row.repeat(rows)}</w:tbl>${paragraph("After table")}<w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:bottom="1440" w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)});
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
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), route === "sync" || route === "bytes" ? ["input.docx"] : ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    const display = pdf.getPage(0).evaluateDisplayList();
    const cells = display.paths.filter(path => path.fillColor !== undefined).flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
    assert.ok(cells.length >= 2);
    return {pdf, cells, glyphs: display.glyphs};
  } finally {await fs.destroy();}
}

// LibreOffice WASM 24.8.8 reference: 13.75pt without padding, 19.75pt
// with either 6pt inset. Font metrics and the after-table gap are separate;
// assert the semantic deltas without introducing a replacement height floor.
for (const route of ["command", "file", "bytes", "sync"]) {
  it(`sizes automatic DOCX rows below 22pt from their content (${route})`, async () => {
    const actual = await convert(document(), route);
    assert.equal(actual.pdf.pageCount, 1);
    assert.equal(actual.glyphs.map(glyph => glyph.unicode).join(""), "Table markerCell controlAfter table");
    for (const cell of actual.cells) assert.ok(cell.height > 0 && cell.height < 22, `automatic row height: ${cell.height}`);
  });

  if (route === "command" || route === "file") continue;

  it(`adds each vertical inset to row height and following content (${route})`, async () => {
    const control = await convert(document(), route);
    for (const [top, bottom] of [[6, 0], [0, 6], [6, 6]] as const) {
      const actual = await convert(document(top, bottom), route);
      assert.equal(actual.pdf.pageCount, 1);
      for (const [index, cell] of actual.cells.entries()) {
        const baseline = control.cells[index]!;
        assert.equal(cell.height - baseline.height, top + bottom);
        assert.equal(cell.y + cell.height, baseline.y + baseline.height);
      }
      for (const [index, glyph] of actual.glyphs.entries()) {
        assert.equal(control.glyphs[index]!.baselineY - glyph.baselineY, index < 24 ? top : top + bottom);
        assert.equal(glyph.matrix[4], control.glyphs[index]!.matrix[4]);
      }
    }
  });

  it(`preserves authored minimum and exact heights (${route})`, async () => {
    for (const rule of ['w:hRule="atLeast"', 'w:hRule="exact"', ""]) for (const height of [18, 30]) {
      const actual = await convert(document(0, 0, `<w:trHeight w:val="${height * 20}" ${rule}/>`), route);
      assert.equal(actual.cells[0]!.height, height);
    }
    const minimum = await convert(document(6, 6, '<w:trHeight w:val="100" w:hRule="atLeast"/>'), route);
    const automatic = await convert(document(6, 6), route);
    assert.equal(minimum.cells[0]!.height, automatic.cells[0]!.height);
    const exact = await convert(document(6, 6, '<w:trHeight w:val="200" w:hRule="exact"/>'), route);
    assert.equal(exact.cells[0]!.height, 10);
  });

  it(`fits short automatic rows on a page and paginates added padding (${route})`, async () => {
    const compact = await convert(document(0, 0, "", 30), route);
    const padded = await convert(document(6, 6, "", 30), route);
    assert.equal(compact.pdf.pageCount, 1);
    assert.equal(padded.pdf.pageCount, 2);
    assert.equal(padded.pdf.extractText().split("Table marker").length - 1, 30);
    assert.ok(padded.pdf.getPage(1).extractText().includes("After table"));
  });
}
