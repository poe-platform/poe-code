import assert from "node:assert/strict";
import {readFile} from "node:fs/promises";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCliSync} from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const p = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
async function convert(input: Uint8Array, route: string) {
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input]]);
  await writeFuseFile(fs, "/input.docx", input);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const result = route === "sync" ? runSofficeCliSync(args, files) : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs,
    ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""),
    stdout: {async write() {}}, stderr: {async write(bytes) {stderr += new TextDecoder().decode(bytes);}}});
  assert.equal(result.exitCode, 0, stderr);
  assert.deepEqual(route === "sync" ? files.get("/input.docx") : await readFuseFile(fs, "/input.docx"), input);
  return PdfDocument.load(route === "sync" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList();
}
for (const route of ["command", "sync"]) {
  it(`matches the attached compatibility-mode table shift (${route})`, async () => {
    const old = await convert(new Uint8Array(await readFile(new URL("./fixtures/table-compat-14.docx", import.meta.url))), route);
    const modern = await convert(new Uint8Array(await readFile(new URL("./fixtures/table-compat-15.docx", import.meta.url))), route);
    const text = modern.glyphs.map(g => g.unicode).join("");
    assert.equal(text, "Table positionLEFTRIGHT");
    for (let i = 0; i < modern.glyphs.length; i++) {
      // This fixture has no selected/default table style: Writer uses its 0.19 cm fallback.
      const delta = i < "Table position".length ? 0 : 190 * 72 / 2540;
      assert.ok(Math.abs(modern.glyphs[i]!.matrix[4] - old.glyphs[i]!.matrix[4] - delta) < 0.002);
      assert.equal(old.glyphs[i]!.baselineY, modern.glyphs[i]!.baselineY);
    }
  });
  it(`uses direct table margins and first-cell border widths (${route})`, async () => {
    for (const mode of [14, 15, undefined]) for (const border of ["single", "nil"]) {
      const input = createStoredZipArchive({
        "word/settings.xml": new TextEncoder().encode(`<w:settings xmlns:w="${ns}"><w:compat>${mode === undefined ? "" : `<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/>`}</w:compat></w:settings>`),
        "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:style w:type="table" w:default="1" w:styleId="Base"><w:tblPr><w:tblCellMar><w:left w:w="400"/></w:tblCellMar></w:tblPr></w:style></w:styles>`),
        "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body>${p("BODY")}<w:tbl><w:tblPr><w:tblCellMar><w:start w:w="40"/></w:tblCellMar><w:tblBorders><w:left w:val="single" w:sz="8"/></w:tblBorders></w:tblPr><w:tr><w:tc><w:tcPr><w:tcMar><w:left w:w="0"/></w:tcMar><w:tcBorders><w:left w:val="${border}" w:sz="96"/></w:tcBorders></w:tcPr>${p("CELL")}</w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)
      });
      const display = await convert(input, route);
      const halfBorder = border === "nil" ? 0 : 6;
      assert.equal(display.glyphs[0]!.matrix[4], 90.1);
      assert.equal(display.glyphs[4]!.matrix[4], 90.1 + (mode === 14 ? -Math.max(2, halfBorder) : halfBorder));
    }
  });
  it(`resolves inherited table distance without changing padding, columns or nested offsets (${route})`, async () => {
    for (const mode of [1, 14, 15, undefined]) for (const indent of [-360, 0, 360]) for (const margin of [0, 108, 240]) {
      const input = createStoredZipArchive({
        "word/settings.xml": new TextEncoder().encode(`<w:settings xmlns:w="${ns}"><w:compat>${mode === undefined ? "" : `<w:compatSetting w:name="compatibilityMode" w:uri="http://schemas.microsoft.com/office/word" w:val="${mode}"/>`}</w:compat></w:settings>`),
        "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}"><w:style w:type="table" w:default="1" w:styleId="Base"><w:tblPr><w:tblCellMar><w:left w:w="${margin}" w:type="dxa"/></w:tblCellMar></w:tblPr></w:style></w:styles>`),
        "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body>${p("BODY")}<w:tbl><w:tblPr><w:tblInd w:w="${indent}" w:type="dxa"/></w:tblPr><w:tblGrid><w:gridCol w:w="1440"/><w:gridCol w:w="1440"/></w:tblGrid><w:tr><w:tc><w:tcPr><w:tcMar><w:left w:w="60"/></w:tcMar></w:tcPr>${p("LEFT")}<w:tbl><w:tr><w:tc>${p("NEST")}</w:tc></w:tr></w:tbl></w:tc><w:tc><w:tcPr><w:tcMar><w:left w:w="60"/></w:tcMar></w:tcPr>${p("RIGHT")}</w:tc></w:tr></w:tbl><w:sectPr><w:pgMar w:left="1800" w:right="1800"/></w:sectPr></w:body></w:document>`)
      });
      const display = await convert(input, route), text = display.glyphs.map(g => g.unicode).join("");
      const x = (word: string) => display.glyphs[text.indexOf(word)]!.matrix[4];
      const origin = 90 + indent / 20 - (mode !== undefined && mode <= 14 ? margin / 20 : 0);
      assert.equal(x("BODY"), 90.1);
      // Nested paragraphs keep their existing cell-relative origin; compatibility only moves the outer table.
      assert.ok(Math.abs(x("LEFT") - (origin + 6.1)) < 0.002);
      assert.equal(x("NEST"), x("LEFT"));
      assert.ok(Math.abs(x("RIGHT") - (origin + 72 + 3.1)) < 0.002);
    }
  });
}
