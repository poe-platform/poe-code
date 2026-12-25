import assert from "node:assert/strict";
import { it } from "node:test";
import { DocxTableWidths } from "./docx-table-widths.js";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSofficeCommand, createLibreofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli } from "./index.js";

const paragraph = (text: string) => `<w:p><w:r><w:rPr><w:rFonts w:ascii="Helvetica" w:hAnsi="Helvetica"/><w:sz w:val="20"/></w:rPr><w:t>${text}</w:t></w:r></w:p>`;
const fixture = (widths: number[], total = 5760, grid = true) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="${total}"/><w:tblLayout w:type="fixed"/></w:tblPr>${grid ? `<w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width}"/>`).join("")}</w:tblGrid>` : ""}${[["First Alpha", "First Beta"], ["Second Alpha", "Second Beta"]].map(row => `<w:tr><w:trPr><w:trHeight w:val="440" w:hRule="atLeast"/></w:trPr>${row.map((text, index) => `<w:tc><w:tcPr><w:shd w:fill="FFFFFF"/><w:tcW w:type="dxa" w:w="${widths[index]}"/></w:tcPr>${paragraph(text)}</w:tc>`).join("")}</w:tr>`).join("")}</w:tbl>${paragraph("After table")}<w:sectPr><w:pgMar w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`)
});
const routes = ["sync", "bytes", "file", "soffice", "libreoffice"] as const;
async function convert(input: Uint8Array, route: typeof routes[number], valid = true) {
  const original = input.slice(), previous = new TextEncoder().encode("Existing PDF");
  const files = new Map([["/input.docx", input], ["/input.pdf", previous]]), fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const args = ["--headless", "--convert-to", "pdf", "/input.docx"];
  let stderr = "";
  const io = { stdout: {async write() {}}, stderr: {async write(bytes: Uint8Array) { stderr += new TextDecoder().decode(bytes); }} };
  const result = route === "sync" ? runSofficeCliSync(args, files) : route === "bytes" ? await runSofficeCli(args, files) : route === "file" ? await runSofficeFileCli(args, {filesystem: fs, ...io}) :
    await (route === "soffice" ? createSofficeCommand() : createLibreofficeCommand()).execute({command: route, cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal, stdin: toByteSource(""), ...io});
  assert.equal(result.exitCode, valid ? 0 : 1, "stderr" in result ? result.stderr : stderr);
  const bytes = route === "sync" || route === "bytes" ? files.get("/input.pdf")! : await readFuseFile(fs, "/input.pdf");
  assert.deepEqual(files.get("/input.docx"), original);
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), original);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  if (!valid) { assert.deepEqual(bytes, previous); return; }
  assert.equal("stderr" in result ? result.stderr : stderr, "");
  return PdfDocument.load(bytes).getPage(0).evaluateDisplayList();
}

for (const route of routes) for (const [widths, total, grid] of [
  [[2880, 2880], 5760, true], [[1440, 4320], 5760, true],
  [[1440, 4320], 5760, false], [[2880, 8640], 5760, true]
] as const) it(`preserves fixed DOCX table and column widths (${route}, ${widths}, grid=${grid})`, async () => {
  const display = (await convert(fixture([...widths], total, grid), route))!;
  const text = display.glyphs.map(g => g.unicode).join("");
  const firstWidth = total / 20 * widths[0] / (widths[0] + widths[1]);
  assert.equal(text, firstWidth === 72 ? "First AlphaFirst BetaSecondAlphaSecond BetaAfter table" : "First AlphaFirst BetaSecond AlphaSecond BetaAfter table");
  for (const [label, x, y] of [["First Alpha", 59.4, 710.6], ["First Beta", 59.4 + firstWidth, 710.6], ["Second", 59.4, 688.6], ["Second Beta", 59.4 + firstWidth, 688.6]] as const) {
    const offset = text.indexOf(label);
    assert.equal(display.glyphs[offset]!.matrix[4], x + 0.1);
    assert.equal(display.glyphs[offset]!.baselineY, y);
  }
  assert.equal(display.glyphs[text.indexOf("After table")]!.matrix[4], 54.1);
  // Explicit cell fills expose the four-inch table width without inventing borders.
  assert.deepEqual(display.paths.slice(0, 2).map(path => path.segments[0]), [
    {kind: "rect", x: 54, y: 698, width: firstWidth, height: 22},
    {kind: "rect", x: 54 + firstWidth, y: 698, width: 288 - firstWidth, height: 22}
  ]);
});

for (const route of routes) for (const widths of [[0, 5760], [-1, 5761], [NaN, 4320]])
it(`rejects invalid fixed widths without publishing (${route}, ${widths})`, async () => {
  await convert(fixture(widths), route, false);
});

for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves fixed table source and existing PDF on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = mergedFixture([2], "", "", [1600, 3200]), previous = new TextEncoder().encode("previous PDF"), reason = new Error("cancel fixed table PDF");
  await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
  const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
  await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
    fs: {...fs, async publish(...args) { controller.abort(reason); return fs.publish!(...args); }},
    ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
    stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
    error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
  assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
  assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
});

const mergedFixture = (spans: number[], grid = "", layout = "", later = [800, 1600, 2400, 3200]) => createStoredZipArchive({
  "word/document.xml": new TextEncoder().encode(`<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr><w:tblW w:type="dxa" w:w="7200"/>${layout}</w:tblPr>${grid}${[spans, later.map(() => 1)].map((row, r) => {
    let column = 0;
    return `<w:tr>${row.map((span, c) => {
      const width = later.slice(column, column + span).reduce((a, b) => a + b, 0); column += span;
      return `<w:tc><w:tcPr><w:tcW w:type="dxa" w:w="${width}"/><w:gridSpan w:val="${span}"/><w:shd w:fill="FFFF00"/></w:tcPr>${paragraph(`${r ? "B" : "A"}${c}`)}</w:tc>`;
    }).join("")}</w:tr>`;
  }).join("")}</w:tbl><w:sectPr><w:pgMar w:left="1080" w:right="1080"/></w:sectPr></w:body></w:document>`)
});

for (const route of routes) for (const spans of (route === "sync" || route === "bytes" ? [[2], [2, 1, 1], [1, 2, 1], [1, 1, 2]] : [[2]]))
for (const grid of ["", "<w:tblGrid/>"]) for (const layout of ["", '<w:tblLayout w:type="autofit"/>', '<w:tblLayout w:type="fixed"/>'])
it(`resolves gridless merged columns (${route}, ${spans}, ${grid}, ${layout})`, async () => {
  const widths = spans.length === 1 ? [1600, 3200] : [800, 1600, 2400, 3200];
  const display = (await convert(mergedFixture(spans, grid, layout, widths), route))!;
  assert.equal(display.glyphs.map(g => g.unicode).join(""), spans.map((_, i) => `A${i}`).join("") + widths.map((_, i) => `B${i}`).join(""));
  const sum = widths.reduce((a, b) => a + b, 0);
  assert.deepEqual(display.paths.slice(spans.length).map(path => path.segments[0]).map(segment => segment?.kind === "rect" ? segment.width : undefined), widths.map(width => width / sum * 360));
});

for (const rows of [
  [[[1, 1600], [1, 3200]], [[2, 4800]]],
  [[[1, 1600], [1, 3200]], [[1, 3200], [1, 1600]]],
  [[[2, 4800]], [[1, 1600], [1, 3200]], [[1, 3200], [1, 1600]]]
]) it(`keeps the earliest resolved ratios: ${JSON.stringify(rows)}`, () => {
  const geometry = new DocxTableWidths();
  geometry.add("tblW", "7200", "dxa");
  for (const row of rows) {
    for (const [span, width] of row) { geometry.add("tcW", String(width), "dxa"); geometry.endCell(span!); }
    geometry.endRow();
  }
  geometry.finish(2, 468)!.forEach((width, index) => assert.ok(Math.abs(width - [120, 240][index]!) < 1e-9));
});

it("rejects partial grids and unresolved spans without replacing the existing PDF", async () => {
  await convert(mergedFixture([2], '<w:tblGrid><w:gridCol w:w="4800"/></w:tblGrid>', "", [1600, 3200]), "soffice", false);
  const geometry = new DocxTableWidths();
  geometry.add("tcW", "4800", "dxa"); geometry.endCell(2); geometry.endRow();
  assert.throws(() => geometry.finish(2, 468), /Unsupported DOCX fixed table grid/);
  const bounded = new DocxTableWidths();
  bounded.endCell(64);
  assert.throws(() => bounded.endRow(), /Unsupported DOCX fixed table grid/);
});

for (const [type, total, expected] of [["dxa", "7200", [120, 240]], ["pct", "2500", [78, 156]], [undefined, undefined, [156, 312]]] as const)
it(`scales resolved merged columns using ${type ?? "available"} width`, () => {
  const geometry = new DocxTableWidths();
  if (type) geometry.add("tblW", total, type);
  geometry.add("tcW", "4800", "dxa"); geometry.endCell(2); geometry.endRow();
  geometry.add("tcW", "1600", "dxa"); geometry.endCell(1);
  geometry.add("tcW", "3200", "dxa"); geometry.endCell(1); geometry.endRow();
  geometry.finish(2, 468)!.forEach((width, index) => assert.ok(Math.abs(width - expected[index]!) < 1e-9));
});

it("preserves defaults when merged cells have no preferred widths", () => {
  const geometry = new DocxTableWidths();
  geometry.endCell(2); geometry.endRow();
  assert.equal(geometry.finish(2, 468), undefined);
  geometry.add("tblW", "7200", "dxa");
  assert.deepEqual(geometry.finish(2, 468), [180, 180]);
});

for (const unspecified of [undefined, "0", "auto", "nil"]) it(`bounds unspecified column geometry (${unspecified})`, () => {
  const geometry = new DocxTableWidths();
  geometry.add("tblW", "5000", "pct");
  for (let column = 0; column < 63; column++) {
    if (column % 2) geometry.add("tcW", "1600", "dxa");
    else if (unspecified !== undefined) geometry.add("tcW", "0", unspecified === "0" ? "dxa" : unspecified);
    geometry.endCell(1);
  }
  assert.throws(() => geometry.endCell(1), /more than 63 columns/);
  geometry.endRow();
  assert.deepEqual(geometry.finish(63, 630), Array<number>(63).fill(10));
  assert.throws(() => geometry.finish(64, 630), /Unsupported DOCX fixed table grid/);
});
