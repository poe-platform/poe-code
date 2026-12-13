import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

// Reduced from recorded Matbee LibreOffice WASM 2.7.2 inputs. The reference
// scales complete grid ratios to tblW for omitted, autofit and fixed layouts.
function fixture(layout: string, widths: number[], total?: number, type = "dxa") {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr>` +
    `${total === undefined ? "" : `<w:tblW w:type="${type}" w:w="${total * 20}"/>`}${layout ? `<w:tblLayout w:type="${layout}"/>` : ""}` +
    `<w:tblCellMar>${["top", "left", "bottom", "right"].map(side => `<w:${side} w:type="dxa" w:w="0"/>`).join("")}</w:tblCellMar></w:tblPr>` +
    `<w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width * 20}"/>`).join("")}</w:tblGrid>` +
    [1, 2].map(row => `<w:tr><w:trPr><w:trHeight w:val="2000" w:hRule="exact"/></w:trPr>` +
      ["CCFFFF", "FFDDCC"].map((fill, col) => `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${(widths[col] ?? 120) * 20}"/><w:shd w:val="clear" w:fill="${fill}"/></w:tcPr>` +
        `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Row ${row} cell ${col + 1}</w:t></w:r></w:p></w:tc>`).join("") + `</w:tr>`).join("") +
    `</w:tbl><w:p/><w:sectPr><w:pgSz w:w="12240" w:h="15840"/><w:pgMar w:top="1440" w:right="1800" w:bottom="1440" w:left="1800"/></w:sectPr></w:body></w:document>`
  )});
}

async function convert(input: Uint8Array, route = "command", valid = true) {
  const original = input.slice(), previous = new TextEncoder().encode("Existing PDF");
  const fs = createMemoryFuseFileSystem(), files = new Map([["/input.docx", input], ["/input.pdf", previous]]);
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
    let stderr = "";
    const io = {stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) {stderr += new TextDecoder().decode(bytes);}}};
    const result = route === "sync" ? runSofficeCliSync(args, files) : route === "async" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
      await createSofficeCommand().execute({command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
    assert.equal(result.exitCode, valid ? 0 : 1, "stderr" in result ? result.stderr : stderr);
    assert.deepEqual(input, original);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
    const bytes = route === "sync" || route === "async" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
    if (!valid) {assert.deepEqual(bytes, previous); return;}
    assert.equal("stderr" in result ? result.stderr : stderr, "");
    const pdf = PdfDocument.load(bytes);
    assert.equal(pdf.getPageCount(), 1);
    return pdf.getPage(0).evaluateDisplayList();
  } finally {await fs.destroy();}
}

function check(display: NonNullable<Awaited<ReturnType<typeof convert>>>, widths: readonly number[]) {
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").split(" ").join(""), "Row1cell1Row1cell2Row2cell1Row2cell2");
  assert.ok(display.glyphs.every(glyph => glyph.fontSize === 12));
  const rectangles = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
  assert.deepEqual(rectangles, [620, 520].flatMap(y => [
    {kind: "rect", x: 90, y, width: widths[0], height: 100},
    {kind: "rect", x: 90 + widths[0]!, y, width: widths[1], height: 100}
  ]));
  assert.deepEqual(display.paths.map(path => path.fillColor && [path.fillColor.r, path.fillColor.g, path.fillColor.b].map(value => Number(value.toFixed(6)))), [
    [0.8, 1, 1], [1, 0.866667, 0.8],
    [0.8, 1, 1], [1, 0.866667, 0.8]
  ]);
}

for (const route of ["command", "sync"]) for (const layout of ["", "autofit", "fixed"]) for (const [grid, total, expected] of [
  [[120, 120], 240, [120, 120]], [[120, 120], 360, [180, 180]],
  [[120, 120], 120, [60, 60]], [[80, 160], 360, [120, 240]],
  [[80, 160], undefined, [80, 160]]
] as const) it(`honors complete grid ratios and total width with ${layout || "omitted"} layout (${route}, ${grid}, total=${total})`, async () => {
  check((await convert(fixture(layout, [...grid], total), route))!, expected);
});

for (const route of ["async", "file"]) it(`honors automatic table widths through ${route}`, async () => {
  check((await convert(fixture("autofit", [80, 160], 360), route))!, [120, 240]);
  await convert(fixture("autofit", [120], 360), route, false);
});

it("rejects incomplete automatic grids without replacing an existing PDF", async () => {
  await convert(fixture("autofit", [120], 360), "command", false);
});

for (const type of ["auto", "pct", "nil"]) it(`does not interpret ${type} table widths as dxa`, async () => {
  check((await convert(fixture("autofit", [80, 160], 360, type)))!, [80, 160]);
});
