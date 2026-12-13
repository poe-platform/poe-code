import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

const ns = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const flag = (value: string | undefined) => value === undefined ? "" : `<w:bidiVisual${value ? ` w:val="${value}"` : ""}/>`;
const colors = ["FF0000", "00FF00", "0000FF"];
function fixture(widths: number[], properties: string, styles = "", paint = false, merged = false) {
  const rows = Array.from({length: 3}, (_, row) => `<w:tr><w:trPr><w:trHeight w:val="1800" w:hRule="exact"/></w:trPr>${widths.flatMap((_, column) => {
    if (merged && row === 1 && column === 1) return [];
    const span = merged && row === 1 && column === 0 ? 2 : 1;
    return [`<w:tc><w:tcPr><w:gridSpan w:val="${span}"/>${paint ? `<w:shd w:fill="${colors[column]}"/><w:tcBorders>${["top", "left", "right"].map(side => `<w:${side} w:val="single" w:sz="8" w:color="${colors[column]}"/>`).join("")}</w:tcBorders>` : ""}</w:tcPr><w:p><w:pPr><w:spacing w:before="0" w:after="0"/></w:pPr><w:r><w:t>${String.fromCharCode(65 + row * widths.length + column)}</w:t></w:r></w:p></w:tc>`];
  }).join("")}</w:tr>`).join("");
  return createStoredZipArchive({
    "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="${ns}"><w:body><w:tbl><w:tblPr><w:tblLayout w:type="fixed"/><w:tblCellMar><w:left w:w="100"/><w:right w:w="240"/></w:tblCellMar>${properties}</w:tblPr><w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width * 20}"/>`).join("")}</w:tblGrid>${rows}</w:tbl><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:left="1800" w:right="1800" w:top="1440" w:bottom="1440"/></w:sectPr></w:body></w:document>`),
    "word/styles.xml": new TextEncoder().encode(`<w:styles xmlns:w="${ns}">${styles}</w:styles>`)
  });
}
type Route = "command" | "file" | "async" | "sync";
async function convert(input: Uint8Array, route: Route) {
  const original = input.slice(), fs = createMemoryFuseFileSystem();
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", Uint8Array.of(1, 2, 3));
    const files = new Map([["/input.docx", input], ["/input.pdf", Uint8Array.of(1, 2, 3)]]);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files)
      : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io})
      : await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(files.get("/input.docx"), original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const pdf = PdfDocument.load(route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf"));
    assert.equal(pdf.pageCount, 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}
const near = (actual: number, expected: number) => assert.ok(Math.abs(actual - expected) < 0.2, `${actual} != ${expected}`);

for (const route of ["command", "file", "async", "sync"] as const) {
  // Recorded LibreOffice controls: first/second X = 95.10/215.10 (equal)
  // or 95.10/175.05 (unequal); enabled = 215.10/95.10 or 255.15/95.10.
  for (const widths of [[120, 120], [80, 160]])
  for (const value of [undefined, "0", "1", ""]) it(`positions bidiVisual ${String(value)} cells of widths ${widths} (${route})`, async () => {
    const display = await convert(fixture(widths, flag(value)), route), rtl = value === "1" || value === "";
    assert.equal(display.glyphs.map(g => g.unicode).join(""), "ABCDEF");
    for (const [index, glyph] of display.glyphs.entries()) {
      near(glyph.matrix[4], 95 + (rtl ? index % 2 === 0 ? widths[1]! : 0 : index % 2 * widths[0]!));
      if (index >= 2) near(display.glyphs[index - 2]!.baselineY - glyph.baselineY, 90);
    }
  });
  it(`inherits table direction and resets false values (${route})`, async () => {
    const base = `<w:style w:type="table" w:styleId="Base"><w:tblPr>${flag("")}</w:tblPr></w:style>`;
    for (const reset of [undefined, "false", "off", "0"]) {
      const styles = base + `<w:style w:type="table" w:styleId="Child" w:default="1"><w:basedOn w:val="Base"/><w:tblPr>${flag(reset)}</w:tblPr></w:style>`;
      const inherited = await convert(fixture([80, 160], "", styles), route);
      near(inherited.glyphs[0]!.matrix[4], reset === undefined ? 255 : 95);
      const named = await convert(fixture([80, 160], '<w:tblStyle w:val="Child"/>', styles.replace(' w:default="1"', "")), route);
      near(named.glyphs[0]!.matrix[4], reset === undefined ? 255 : 95);
      const direct = await convert(fixture([80, 160], flag("false"), styles), route);
      near(direct.glyphs[0]!.matrix[4], 95);
    }
    near((await convert(fixture([80, 160], ""), route)).glyphs[0]!.matrix[4], 95);
  });
  it(`moves unequal cells, margins, fills and borders together with alignment and merged cells (${route})`, async () => {
    const widths = [60, 80, 100];
    for (const alignment of ["left", "center", "right"]) {
      const properties = `<w:jc w:val="${alignment}"/><w:tblInd w:w="400" w:type="dxa"/>`;
      const control = await convert(fixture(widths, properties, "", true, true), route);
      const actual = await convert(fixture(widths, properties + flag("on"), "", true, true), route);
      assert.equal(actual.glyphs.map(g => g.unicode).join(""), "ABCDFGHI");
      const offsets = [180, 40, -140, 100, -140, 180, 40, -140];
      actual.glyphs.forEach((glyph, index) => {near(glyph.matrix[4] - control.glyphs[index]!.matrix[4], offsets[index]!); near(glyph.baselineY, control.glyphs[index]!.baselineY);});
      const rects = (display: typeof actual) => display.paths.filter(path => path.fillColor).flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
      const before = rects(control), after = rects(actual);
      assert.equal(after.length, 8);
      after.forEach((rect, index) => {near(rect.x - before[index]!.x, offsets[index]!); near(rect.width, before[index]!.width); near(rect.height, before[index]!.height);});
      const fills = actual.paths.filter(path => path.fillColor), borders = actual.paths.filter(path => path.strokeColor);
      const controlBorders = control.paths.filter(path => path.strokeColor);
      const reflection = Math.min(...before.map(rect => rect.x)) + Math.max(...before.map(rect => rect.x + rect.width));
      assert.equal(borders.length, 19);
      after.forEach((rect, index) => {
        const border = borders.find(path => JSON.stringify(path.strokeColor) === JSON.stringify(fills[index]!.fillColor) &&
          path.segments.some(segment => "y" in segment && Math.abs(segment.y - rect.y - rect.height + 0.5) < 0.002));
        assert.ok(border, "cell border keeps its color and row");
        const xs = border.segments.flatMap(segment => "x" in segment ? [segment.x] : []);
        const original = controlBorders.find(path => JSON.stringify(path.strokeColor) === JSON.stringify(fills[index]!.fillColor) &&
          path.segments.some(segment => "y" in segment && Math.abs(segment.y - rect.y - rect.height + 0.5) < 0.002));
        assert.ok(original, "control has the same colored row border");
        const originalXs = original.segments.flatMap(segment => "x" in segment ? [segment.x] : []);
        // Mirroring preserves the resolved joins, including interior-row corner insets.
        near(Math.min(...xs), reflection - Math.max(...originalXs));
        near(Math.max(...xs), reflection - Math.min(...originalXs));
      });
    }
  });
}
