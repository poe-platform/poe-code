import assert from "node:assert/strict";
import {it} from "node:test";
import {PdfDocument} from "@poe-code/pdf-ast";
import {createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile} from "@poe-code/safe-fs/core";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {createCommandArguments, toByteSource} from "safe-bash-contracts";
import {createSofficeCommand, createStoredZipArchive, runSofficeCli, runSofficeCliSync, runSofficeFileCli} from "./index.js";

// Reduced from recorded Matbee LibreOffice WASM 2.7.2 inputs. The reference
// scales complete grid ratios to tblW for omitted, autofit and fixed layouts.
function fixture(layout: string, widths: number[] | undefined, total?: number, type = "dxa", cells: (number | "auto" | "nil" | undefined)[] = widths?.length ? widths : [80, 160], page = [612, 90, 90]) {
  return createStoredZipArchive({"word/document.xml": new TextEncoder().encode(
    `<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:tbl><w:tblPr>` +
    `${total === undefined ? "" : `<w:tblW w:type="${type}" w:w="${type === "pct" ? total : total * 20}"/>`}${layout ? `<w:tblLayout w:type="${layout}"/>` : ""}` +
    `<w:tblCellMar>${["top", "left", "bottom", "right"].map(side => `<w:${side} w:type="dxa" w:w="0"/>`).join("")}</w:tblCellMar></w:tblPr>` +
    (widths ? `<w:tblGrid>${widths.map(width => `<w:gridCol w:w="${width * 20}"/>`).join("")}</w:tblGrid>` : "") +
    [1, 2].map(row => `<w:tr><w:trPr><w:trHeight w:val="2000" w:hRule="exact"/></w:trPr>` +
      ["CCFFFF", "FFDDCC"].map((fill, col) => `<w:tc><w:tcPr>${cells[col] !== undefined ? `<w:tcW w:type="${typeof cells[col] === "number" ? "dxa" : cells[col]}" w:w="${typeof cells[col] === "number" ? cells[col] * 20 : 0}"/>` : ""}<w:shd w:val="clear" w:fill="${fill}"/></w:tcPr>` +
        `<w:p><w:pPr><w:spacing w:before="0" w:after="0" w:line="240" w:lineRule="auto"/></w:pPr><w:r><w:rPr><w:rFonts w:ascii="Arial" w:hAnsi="Arial"/><w:sz w:val="24"/></w:rPr><w:t>Row ${row} cell ${col + 1}</w:t></w:r></w:p></w:tc>`).join("") + `</w:tr>`).join("") +
    `</w:tbl><w:p/><w:sectPr><w:pgSz w:w="${page[0]! * 20}" w:h="15840"/><w:pgMar w:top="1440" w:right="${page[2]! * 20}" w:bottom="1440" w:left="${page[1]! * 20}"/></w:sectPr></w:body></w:document>`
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

function check(display: NonNullable<Awaited<ReturnType<typeof convert>>>, widths: readonly number[], left = 90) {
  assert.equal(display.glyphs.map(glyph => glyph.unicode).join("").split(" ").join(""), "Row1cell1Row1cell2Row2cell1Row2cell2");
  assert.ok(display.glyphs.every(glyph => glyph.fontSize === 12));
  const rectangles = display.paths.flatMap(path => path.segments.filter(segment => segment.kind === "rect"));
  assert.deepEqual(rectangles, [620, 520].flatMap(y => [
    {kind: "rect", x: left, y, width: widths[0], height: 100},
    {kind: "rect", x: left + widths[0]!, y, width: widths[1], height: 100}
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

for (const type of ["auto", "nil"]) it(`does not interpret ${type} table widths as dxa`, async () => {
  check((await convert(fixture("autofit", [80, 160], 360, type)))!, [80, 160]);
});

// Recorded gridless WASM separators are x=210 for a 360pt table and x=234
// for the default 432pt table, starting at x=90.
for (const route of ["command", "sync"]) for (const layout of ["", "autofit", "fixed"]) for (const grid of [undefined, []])
for (const total of [360, undefined]) it(`preserves gridless cell ratios (${route}, ${layout || "omitted"}, grid=${grid ? "empty" : "absent"}, total=${total})`, async () => {
  check((await convert(fixture(layout, grid, total), route))!, total ? [120, 240] : [144, 288]);
});

for (const route of ["async", "file"]) it(`preserves gridless ratios through ${route}`, async () => {
  check((await convert(fixture("autofit", undefined, 360), route))!, [120, 240]);
  check((await convert(fixture("fixed", undefined), route))!, [144, 288]);
});

for (const route of ["command", "sync"]) for (const cells of [[0, 0], [undefined, undefined]])
it(`retains default columns without usable cell widths (${route}, ${cells})`, async () => {
  check((await convert(fixture("autofit", undefined, undefined, "dxa", cells), route))!, [216, 216]);
});

for (const route of ["command", "sync"]) for (const cells of [[0, 160], [80, undefined]])
it(`retains unspecified column slots (${route}, ${cells})`, async () => {
  check((await convert(fixture("autofit", undefined, 360, "dxa", cells), route))!, [180, 180]);
});

// Recorded Matbee LibreOffice WASM 2.7.2: an explicit 360pt total gives
// equal 180pt columns. Without tblW, zero/auto/nil use the 432pt text area;
// an omitted first tcW uses the remaining 160pt preference as the total
// only in automatic layout. Fixed layout still uses the containing width.
for (const route of ["command", "sync"]) for (const layout of ["", "fixed"])
for (const grid of [undefined, [], [80, 160]]) for (const total of [360, undefined])
for (const first of [0, "auto", "nil", undefined] as const)
it(`resolves unspecified preferred widths (${route}, ${layout}, grid=${JSON.stringify(grid)}, total=${total}, first=${first})`, async () => {
  const expected = grid?.length ? total ? [120, 240] : [80, 160] :
    total ? [180, 180] : first === undefined && layout !== "fixed" ? [80, 80] : [216, 216];
  check((await convert(fixture(layout, grid, total, "dxa", [first, 160]), route))!, expected);
});

for (const route of ["async", "file"]) it(`resolves unspecified widths through ${route}`, async () => {
  check((await convert(fixture("fixed", undefined, 360, "dxa", [0, 160]), route))!, [180, 180]);
  await convert(fixture("fixed", [120], 360, "dxa", [0, 160]), route, false);
});

for (const route of ["command", "sync"]) for (const first of [0, "auto", "nil", undefined] as const)
for (const total of [undefined, 2500]) for (const layout of ["", "fixed"])
it(`uses containing width for unspecified cells (${route}, ${layout}, first=${first}, total=${total})`, async () => {
  const width = total ? 150 : first === undefined && layout !== "fixed" ? 80 : 300;
  check((await convert(fixture(layout, undefined, total, "pct", [first, 160], [720, 72, 48]), route))!, [width, width], 72);
});

for (const type of ["dxa", "pct"]) for (const failure of ["input limit", "output limit", "cancel"] as const)
it(`preserves ${type} gridless source and existing output on ${failure}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = fixture("fixed", undefined, type === "pct" ? 2500 : undefined, type, [0, 160]), previous = new TextEncoder().encode("Existing PDF"), reason = new Error("cancel gridless table PDF");
  try {
    await writeFuseFile(fs, "/input.docx", input);
    await writeFuseFile(fs, "/input.pdf", previous);
    const command = createSofficeCommand({limits: failure === "input limit" ? {maxInputBytes: 1} : failure === "output limit" ? {maxOutputBytes: 1} : {}});
    await assert.rejects(async () => command.execute({command: "soffice", cwd: "/", env: {},
      fs: {...fs, async publish(...args) {controller.abort(reason); return fs.publish!(...args);}},
      ...createCommandArguments(["--convert-to", "pdf", "/input.docx"]), signal: controller.signal,
      stdin: toByteSource(""), stdout: {async write() {}}, stderr: {async write() {}}}),
      error => failure === "cancel" ? error === reason : error instanceof Error && error.message.toLowerCase().includes("limit"));
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});

// Recorded Matbee LibreOffice WASM 2.7.2 totals: 108, 216, 324, 432, 432pt.
// OOXML stores percentages in fiftieths of a percent; values above 100% clamp.
for (const route of ["command", "sync"]) for (const layout of ["", "autofit", "fixed"])
for (const [percent, widths] of [[1250, [36, 72]], [2500, [72, 144]], [3750, [108, 216]], [5000, [144, 288]], [6000, [144, 288]]] as const)
it(`resolves percentage table width (${route}, ${layout || "omitted"}, ${percent})`, async () => {
  const display = (await convert(fixture(layout, [80, 160], percent, "pct"), route))!;
  check(display, widths);
  const firstCell = display.glyphs.filter(glyph => glyph.matrix[4] < 90 + widths[0] && glyph.baselineY > 620);
  assert.equal(new Set(firstCell.map(glyph => glyph.baselineY)).size, percent === 1250 ? 2 : 1);
});

for (const route of ["command", "sync", "async", "file"])
it(`uses the actual page and margins for percentage tables (${route})`, async () => {
  const page = [720, 72, 48]; // 600pt text area, rather than the recorded 432pt.
  check((await convert(fixture("fixed", [80, 160], 2500, "pct", undefined, page), route))!, [100, 200], 72);
  await convert(fixture("fixed", [80, 160], NaN, "pct", undefined, page), route, false);
});

for (const cells of [[80, 160], [undefined, undefined]])
it(`applies a percentage total without a grid (${cells})`, async () => {
  check((await convert(fixture("autofit", undefined, 2500, "pct", cells)))!, cells[0] ? [72, 144] : [108, 108]);
});

for (const cancel of [false, true]) it(`keeps unspecified table storage bounded and releases retained pages (cancel=${cancel})`, async t => {
  const input = fixture("fixed", undefined, 1250, "pct", [0, 160]), previous = new TextEncoder().encode("Existing PDF");
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error("cancel percentage table");
  const stores = new Set<PagedStorage>(); let writes = 0;
  const {read, write, close} = PagedStorage.prototype;
  t.mock.method(PagedStorage.prototype, "read", async function(this: PagedStorage, position: number, length: number) {
    assert.ok(length <= 16384); return read.call(this, position, length);
  });
  t.mock.method(PagedStorage.prototype, "write", async function(this: PagedStorage, position: number, bytes: Uint8Array) {
    stores.add(this); writes++; assert.ok(bytes.length <= 16384);
    if (cancel) controller.abort(reason);
    return write.call(this, position, bytes);
  });
  t.mock.method(PagedStorage.prototype, "close", async function(this: PagedStorage) {
    await close.call(this); stores.delete(this);
  });
  try {
    await writeFuseFile(fs, "/input.docx", input); await writeFuseFile(fs, "/input.pdf", previous);
    const operation = runSofficeFileCli(["--convert-to", "pdf", "/input.docx"], {filesystem: fs, signal: controller.signal,
      stdout: {async write() {}}, stderr: {async write() {}}});
    if (cancel) await assert.rejects(operation, error => error === reason);
    else assert.equal((await operation).exitCode, 0);
    assert.ok(writes > 0); assert.equal(stores.size, 0);
    assert.deepEqual(await readFuseFile(fs, "/input.docx"), input);
    if (cancel) assert.deepEqual(await readFuseFile(fs, "/input.pdf"), previous);
    else check(PdfDocument.load(await readFuseFile(fs, "/input.pdf")).getPage(0).evaluateDisplayList(), [54, 54]);
    assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry => new TextDecoder().decode(entry.name)).sort(), ["input.docx", "input.pdf"]);
  } finally {await fs.destroy();}
});
