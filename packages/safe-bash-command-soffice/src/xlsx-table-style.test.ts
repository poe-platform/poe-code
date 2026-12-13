import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { PdfDocument } from "@poe-code/pdf-ast";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { xlsxMetadata } from "./xlsx-parts.js";
import { createSofficeCommand, createStoredZipArchive, readZipArchiveEntries, runSofficeCli, runSofficeCliSync } from "./index.js";

// LibreOffice/core 8d2c7f9d472e7445b58f10df5fb1a365ebbb5573 (MPL-2.0):
// sc/qa/unit/data/xlsx/tableStyleInnerBorders.xlsx, SHA256
// 69cc43ed1761bf5e17ca93d5baea2192a75ba8afa7343e538682b6322dca1d46.
// Controls change only table1.xml: disable row stripes or remove tableStyleInfo.
for (const variant of ["", "-no-stripes", "-none"]) it(`prints custom table style${variant} with command/API parity`, async () => {
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/table-style${variant}.xlsx`, import.meta.url)));
  const args = ["--headless", "--convert-to", "pdf", "--outdir", "/out", "/input.xlsx"];
  const previous = new TextEncoder().encode("existing PDF");
  const syncFiles = new Map([["/input.xlsx", input], ["/out/input.pdf", previous]]);
  assert.equal(runSofficeCliSync(args, syncFiles).exitCode, 1);
  assert.deepEqual(syncFiles.get("/out/input.pdf"), previous);
  let reference: Uint8Array | undefined;
  for (const route of ["async", "command"]) {
    const files = new Map([["/input.xlsx", input]]), fs = createMemoryFuseFileSystem();
    await mkdirFusePath(fs, "/out");
    await writeFuseFile(fs, "/input.xlsx", input);
    let stderr = "";
    const result = route === "async" ? await runSofficeCli(args, files) : await createSofficeCommand().execute({
      command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
      stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
    });
    assert.equal(result.exitCode, 0, "stderr" in result ? result.stderr : stderr);
    const output = route === "async" ? files.get("/out/input.pdf")! : await readFuseFile(fs, "/out/input.pdf");
    if (reference) assert.deepEqual(output, reference);
    reference = output;
    assert.deepEqual(route === "async" ? files.get("/input.xlsx") : await readFuseFile(fs, "/input.xlsx"), input);
    const pdf = PdfDocument.load(output), display = pdf.getPage(0).evaluateDisplayList();
    const fills = display.paths.filter(path => path.fillColor);
    const borders = display.paths.filter(path => path.strokeColor);
    assert.equal(fills.length, variant === "" ? 12 : 0);
    assert.equal(borders.length > 0, variant !== "-none");
    assert.equal(display.glyphs.find(glyph => glyph.unicode === "N")?.fontName?.includes("Bold") ?? false, variant !== "-none");
    assert.deepEqual(pdf.extractText().split("\n").map(s => s.trim()).filter(Boolean), [
      "Name", "Number", "Date", "adas", "2", "12/1/2012", "yxcyxc", "3", "12/2/2012", "ads", "4", "12/3/2012",
      "ycxvyx", "1", "12/4/2012", "qwewq", "5", "12/5/2012", "xcy", "6", "12/6/2012", "asdas", "7", "12/7/2012"
    ]);
    if (variant !== "-none") {
      const vertical = borders.filter(path => path.segments.length === 3 && path.segments[0]!.kind === "move" && path.segments[2]!.kind === "line" && path.segments[0]!.x === path.segments[2]!.x);
      const horizontal = borders.filter(path => path.segments.length === 3 && path.segments[0]!.kind === "move" && path.segments[2]!.kind === "line" && path.segments[0]!.y === path.segments[2]!.y);
      assert.equal(new Set(vertical.map(path => (path.segments[0] as { x: number }).x)).size, 4, "outer and internal column borders");
      assert.equal(new Set(horizontal.map(path => (path.segments[0] as { y: number }).y)).size, 9, "outer and internal row borders");
    }
    if (!variant) {
      assert.equal(new Set(fills.map(path => (path.segments[0] as { y: number }).y)).size, 4, "four alternating striped rows");
      assert.deepEqual(Object.values(fills[0]!.fillColor!).map(c => Math.round(c * 255)), [242, 206, 238]);
    }
  }
});

it("keeps direct formatting, outside cells and the source workbook intact, and bounds blank table cells", async () => {
  const { readXlsx } = await import("@poe-code/spreadsheet-format-xlsx/xlsx");
  const { defaultSsconvertLimits } = await import("@poe-code/spreadsheet-engine");
  const { metadataNode } = await import("@poe-code/spreadsheet-engine/codecs/xlsx-write-support");
  const { xlsxTableSheets } = await import("./xlsx-table-styles.js");
  const context = { signal: new AbortController().signal, limits: { ...defaultSsconvertLimits, cells: 100 },
    own() {}, environment: { env: {}, locale: "C", timezone: "UTC" } };
  const input = new Uint8Array(readFileSync(new URL("./fixtures/table-style.xlsx", import.meta.url)));
  const book = await readXlsx(input, context), sheet = book.sheets[0]!;
  const header = sheet.cells[0]!, date = sheet.cells.find(c => c.row === 1 && c.column === 2)!;
  const plain = date.style!.gnumeric!;
  const direct = { ...header, style: { ...header.style, gnumeric: plain,
    xlsx: { name: "xf", namespace: "", attributes: { fontId: "1", fillId: "2", borderId: "1" }, text: "", children: [] } } };
  const outside = { ...header, row: 10, column: 10 };
  const source = { ...book, sheets: [{ ...sheet, cells: [direct, ...sheet.cells.slice(1).filter(c => c.row !== 2 || c.column !== 1), outside] }] };
  const before = structuredClone(source);
  const projected = xlsxTableSheets(source, context)[0]!;
  assert.deepEqual(source, before);
  assert.equal(projected.cells.find(c => c.row === 10), outside);
  const style = metadataNode(projected.cells[0]!.style!.gnumeric)!;
  assert.equal(style.children.find(c => c.name === "Font")!.attributes.Bold, "0", "direct font overrides header bold");
  assert.equal(style.attributes.Shade, "0");
  assert.equal(style.children.find(c => c.name === "StyleBorder")!.children.length, 0, "explicit empty borders override table");
  assert.equal(projected.cells.length, 25, "missing cell inside table is materialized");
  assert.equal(projected.cells.find(c => c.row === 1 && c.column === 2)!.format, date.format);
  assert.throws(() => xlsxTableSheets(source, { ...context, limits: { ...context.limits, cells: 24 } }), /table style cell limit/);
  assert.throws(() => xlsxTableSheets(source, { ...context, limits: { ...context.limits, workbookWork: 1 } }), /limit/);
});

it("refuses an unavailable table style without replacing an existing PDF", async () => {
  const ns = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
  const rel = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";
  const input = createStoredZipArchive(Object.fromEntries(Object.entries({
    ...xlsxMetadata("Sheet1"),
    "xl/worksheets/sheet1.xml": `<worksheet xmlns="${ns}" xmlns:r="${rel}"><sheetData><row r="1"><c r="A1"><v>42</v></c></row></sheetData><tableParts><tablePart r:id="table"/></tableParts></worksheet>`,
    "xl/worksheets/_rels/sheet1.xml.rels": `<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="table" Type="${rel}/table" Target="../tables/table1.xml"/></Relationships>`,
    "xl/tables/table1.xml": `<table xmlns="${ns}" ref="A1:A1"><tableStyleInfo name="MissingStyle"/></table>`
  }).map(([name, value]) => [name, new TextEncoder().encode(value)])));
  const existing = new TextEncoder().encode("existing PDF"), files = new Map([["/input.xlsx", input], ["/input.pdf", existing]]);
  const result = await runSofficeCli(["--convert-to", "pdf", "/input.xlsx"], files);
  assert.equal(result.exitCode, 1);
  assert.ok(result.stderr.includes("Unsupported XLSX table style: MissingStyle"));
  assert.deepEqual(files.get("/input.pdf"), existing);
  assert.deepEqual(files.get("/input.xlsx"), input);
});

// Book1_custom.xlsx from the same LibreOffice revision, with revision metadata removed.
// Original SHA256: 04fab5c43604fc59a084c240960bc16b35b23357ced56047944559ab44273747.
for (const fixture of ["custom-table-style", "table-style", "table-style-no-stripes", "table-style-none"]) it(`retains ${fixture} through XLSX conversion and reopening`, async t => {
  t.mock.timers.enable({apis: ["Date"], now: Date.UTC(2030, 0, 1)});
  const input = new Uint8Array(readFileSync(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url)));
  const args = ["--headless", "--convert-to", "xlsx", "--outdir", "/out", "/input.xlsx"];
  const files = new Map([["/input.xlsx", input]]);
  const result = await runSofficeCli(args, files);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(files.get("/input.xlsx"), input);
  const saved = files.get("/out/input.xlsx")!;
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/out");
  await writeFuseFile(fs, "/input.xlsx", input);
  t.mock.timers.setTime(Date.UTC(2030, 0, 1, 0, 0, 2));
  const command = await createSofficeCommand().execute({
    command: "soffice", cwd: "/", env: {}, fs, ...createCommandArguments(args), signal: new AbortController().signal,
    stdin: toByteSource(""), stdout: { async write() {} }, stderr: { async write() {} }
  });
  assert.equal(command.exitCode, 0);
  // Exports timestamp their ZIP headers; preserve exact member order and bytes.
  assert.deepEqual([...readZipArchiveEntries(await readFuseFile(fs, "/out/input.xlsx"))], [...readZipArchiveEntries(saved)]);
  const reopened = new Map([["/input.xlsx", saved]]);
  const csvArgs = ["--convert-to", "csv", "/input.xlsx"];
  assert.equal((await runSofficeCli(csvArgs, files)).exitCode, 0);
  const csvResult = await runSofficeCli(csvArgs, reopened);
  assert.equal(csvResult.exitCode, 0, csvResult.stderr);
  assert.deepEqual(reopened.get("/input.csv"), files.get("/input.csv"));
  if (fixture === "custom-table-style") assert.ok(new TextDecoder().decode(reopened.get("/input.csv")).includes("Summary,,,382"));
});
