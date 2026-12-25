import assert from "node:assert/strict";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

type Route = "command" | "file" | "async" | "sync";
const encode = (text: string) => new TextEncoder().encode(text);
function authored(horizontal: number, vertical: number, swapped: boolean, look: string) {
  const ns = 'xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"';
  const paragraph = (text: string) => `<w:p><w:r><w:t>${text}</w:t></w:r></w:p>`;
  const region = (name: string, bold: boolean) => `<w:tblStylePr w:type="${name}"><w:pPr><w:ind w:left="${bold ? 360 : 120}"/></w:pPr><w:rPr><w:b w:val="${bold ? 1 : 0}"/><w:sz w:val="${bold ? 36 : 28}"/></w:rPr></w:tblStylePr>`;
  return createStoredZipArchive({
    "word/document.xml": encode(`<w:document ${ns}><w:body>${paragraph("Before")}<w:tbl><w:tblPr><w:tblStyle w:val="Bands"/><w:tblLook ${look}/><w:tblCellMar><w:left w:w="0"/><w:right w:w="0"/></w:tblCellMar></w:tblPr><w:tblGrid><w:gridCol w:w="2400"/><w:gridCol w:w="2400"/></w:tblGrid>${[1,2,3,4].map(row => `<w:tr>${[1,2].map(column => `<w:tc>${paragraph(`R${row}C${column}`)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl><w:tbl><w:tr><w:tc>${paragraph("Other")}</w:tc></w:tr></w:tbl>${paragraph("After")}<w:sectPr><w:pgMar w:left="1800"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": encode(`<w:styles ${ns}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="24"/></w:rPr></w:rPrDefault></w:docDefaults><w:style w:type="table" w:styleId="Bands">${region(`band${horizontal}Horz`, !swapped)}${region(`band${vertical}Vert`, swapped)}</w:style></w:styles>`)
  });
}
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), files = new Map([["/input.docx", input]]), fs = createMemoryFuseFileSystem();
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
  try {
    await writeFuseFile(fs, "/input.docx", input);
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({fs, cwd: "/", signal: new AbortController().signal, command: "soffice", env: {}, ...createCommandArguments(args), stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual(files.get("/input.docx"), original);
    const pdf = await PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally { await fs.destroy(); }
}
// Bold/size intersection selections recorded with LibreOffice WASM 24.8.8.0,
// @matbee/libreoffice-converter 2.7.2. Exercise each renderer, then its API wrappers.
for (const route of ["command", "sync", "file", "async"] as const)
for (const [horizontal, vertical] of route === "command" || route === "sync" ? [[1,1], [1,2], [2,1], [2,2]] as const : [[1,1]] as const)
for (const swapped of route === "command" || route === "sync" ? [false, true] : [false])
for (const [mode, look, hEnabled, vEnabled] of [
  ["both", 'w:val="0000" w:noHBand="0" w:noVBand="0"', true, true],
  ["horizontal", 'w:val="0400"', true, false],
  ["vertical", 'w:val="0200"', false, true],
  ["neither", 'w:val="0000" w:noHBand="1" w:noVBand="1"', false, false]
] as const)
it(`prefers vertical band formatting at H${horizontal}/V${vertical} intersections, swapped=${swapped}, ${mode} (${route})`, async () => {
  const page = await convert(authored(horizontal, vertical, swapped, look), route);
  assert.equal(page.glyphs.map(g => g.unicode).join(""), "BeforeR1C1R1C2R2C1R2C2R3C1R3C2R4C1R4C2OtherAfter");
  const hCells = horizontal === 1 ? [0,1,4,5] : [2,3,6,7];
  const vCells = vertical === 1 ? [0,2,4,6] : [1,3,5,7];
  for (let cell = 0; cell < 8; cell++) {
    const bold = vEnabled && vCells.includes(cell) ? swapped : hEnabled && hCells.includes(cell) ? !swapped : undefined;
    const glyphs = page.glyphs.slice(6 + cell * 4, 10 + cell * 4);
    for (const glyph of glyphs) {
      assert.equal(glyph.fontName, bold ? "Helvetica-Bold" : "Helvetica", `cell ${cell}`);
      assert.equal(glyph.fontSize, bold === undefined ? 12 : bold ? 18 : 14, `cell ${cell}`);
      assert.deepEqual(glyph.color, {r: 0, g: 0, b: 0});
    }
    assert.equal(glyphs[0]!.matrix[4], 90.1 + cell % 2 * 120 + (bold === undefined ? 0 : bold ? 18 : 6), `cell ${cell} paragraph indentation`);
  }
  for (const glyph of [...page.glyphs.slice(0, 6), ...page.glyphs.slice(-10)]) {
    assert.equal(glyph.fontName, "Helvetica");
    assert.equal(glyph.fontSize, 12);
  }
});
