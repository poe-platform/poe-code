import { readFile } from "node:fs/promises";
import { read, utils } from "@e965/xlsx";
import { expect, it } from "vitest";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "@poe-code/spreadsheet-engine/contracts";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createVfsOutput } from "@poe-code/spreadsheet-engine/io/publication";
import { createEngine, defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { setCellText } from "@poe-code/spreadsheet-engine/workbook/updates/index";
import { readXlsx, createXlsxWriter } from "./xlsx.js";

const context: CapabilityContext = { own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" } };
function edit(book: Workbook, row: number, column: number, text: string) {
  return setCellText(book, { sheet: book.sheets[0]!.id, startRow: row, endRow: row, startColumn: column, endColumn: column }, text, context);
}
it.each(["dynamic", "legacy"])("resizes only %s arrays across repeated edits and XLSX saves", async kind => {
  let book = await readXlsx(await readFile(new URL(`./fixtures/${kind}-array-resize.xlsx`, import.meta.url)), context);
  const metadata = book.unsupportedRecords?.find(record => record.kind === "metadata");
  const dynamic = kind === "dynamic";
  expect(book.sheets[0]!.formulaGroups![0]!.dynamic ?? false).toBe(dynamic);
  for (const [row, expression] of ["=SUM(ANCHORARRAY(A1))", "=ROWS(ANCHORARRAY(A1))", "=COLUMNS(ANCHORARRAY(A1))"].entries())
    book = edit(book, row, 6, expression);
  for (const [rows, columns] of [[3, 3], [1, 2], [5, 4], [1, 1], [2, 3]] as const) {
    book = recalculateWorkbook(edit(edit(book, 0, 4, String(rows)), 1, 4, String(columns)), context);
    const height = dynamic ? rows : 3, width = dynamic ? columns : 3;
    const range = height === 1 && width === 1 ? "A1" : `A1:${utils.encode_cell({ r: height - 1, c: width - 1 })}`;
    expect(book.sheets[0]!.formulaGroups![0]!.range).toEqual({ startRow: 0, startColumn: 0, endRow: height - 1, endColumn: width - 1 });
    const bytes = await createXlsxWriter("2008")(book, [], context);
    const independent = read(bytes, { xlfn: true }).Sheets.Sheet1!;
    for (let row = 0; row < 5; row++) for (let column = 0; column < 4; column++) {
      const address = utils.encode_cell({ r: row, c: column }), cell = independent[address];
      if (row >= height || column >= width) { expect(cell?.v, address).toBeUndefined(); continue; }
      const r = rows === 1 && !dynamic ? 0 : row, c = columns === 1 && !dynamic ? 0 : column;
      expect(cell, address).toMatchObject(r >= rows || c >= columns ? { t: "e", v: 42, F: range }
        : { t: "n", v: (r + 1) * (c + 1), F: range });
    }
    expect(independent.A1!.f).toContain("_xlfn.MAKEARRAY($E$1,$E$2,");
    if (dynamic) expect(independent.G1).toMatchObject({ t: "n", v: rows * (rows + 1) * columns * (columns + 1) / 4 });
    expect(independent.G2).toMatchObject({ t: "n", v: height });
    expect(independent.G3).toMatchObject({ t: "n", v: width });
    book = await readXlsx(bytes, context);
    expect(book.sheets[0]!.formulaGroups![0]!.dynamic ?? false).toBe(dynamic);
    expect(book.unsupportedRecords?.find(record => record.kind === "metadata")?.data).toEqual(metadata?.data);
    expect(book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 0)?.style?.xlsxCellMetadata).toBe(dynamic ? "1" : undefined);
  }
});
it("serializes a blocked dynamic array without changing the blocker, then recovers after reload", async () => {
  let book = await readXlsx(await readFile(new URL("./fixtures/dynamic-array-resize.xlsx", import.meta.url)), context);
  book = edit(edit(edit(book, 0, 4, "5"), 1, 4, "3"), 3, 1, "999");
  book = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(book, [], context);
  expect(read(bytes).Sheets.Sheet1!.B4).toMatchObject({ t: "n", v: 999 });
  book = await readXlsx(bytes, context);
  expect(book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 0)?.value).toEqual({ kind: "error", value: "#SPILL!" });
  expect(book.sheets[0]!.formulaGroups![0]).toMatchObject({ dynamic: true, range: { startRow: 0, endRow: 0, startColumn: 0, endColumn: 0 } });
  book = recalculateWorkbook(edit(book, 3, 1, ""), context, true);
  const restored = read(await createXlsxWriter("2008")(book, [], context)).Sheets.Sheet1!;
  expect(restored.C5).toMatchObject({ t: "n", v: 15, F: "A1:C5" });
});

it.each(["cells", "work", "parser", "cancel"] as const)("preserves existing output when resizing hits %s limits", async mode => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const input = await readFile(new URL("./fixtures/dynamic-array-resize.xlsx", import.meta.url));
  const guard = new TextEncoder().encode("original destination");
  await writeFuseFile(fs, "/input.xlsx", input); await writeFuseFile(fs, "/output.xlsx", guard);
  let evaluated = false;
  const engine = createEngine({
    codecs: [{ id: "xlsx", description: "XLSX", extensions: ["xlsx"], probeContent: () => true,
      read: readXlsx, write: createXlsxWriter("2008") }],
    filesystem: { async read(uri) { return [await readFuseFile(fs, uri)]; },
      async write(uri, bytes) { await writeFuseFile(fs, uri, bytes); }, openOutput: createVfsOutput(fs) },
    limits: mode === "cells" ? { cells: 21 } : mode === "work" ? { workbookWork: 200 } : mode === "parser" ? { formulaDepth: 2 } : {},
    formulas: { async recalculate(book, context, options) {
      return recalculateWorkbook(book, context, options, undefined, undefined, () => {
        evaluated = true; if (mode === "cancel") controller.abort(new Error("resize cancelled"));
      });
    } }
  });
  try {
    await expect(engine.convert({ input: { kind: "resource", uri: "/input.xlsx" }, destination: { kind: "resource", uri: "/output.xlsx" },
      updateExpressions: ["E1=5", "E2=4"], recalc: true }, { signal: controller.signal }))
      .rejects.toThrow(mode === "cancel" ? "resize cancelled" : "limit");
    if (mode === "cancel") expect(evaluated).toBe(true);
    expect(await readFuseFile(fs, "/output.xlsx")).toEqual(guard);
    expect(Buffer.from(await readFuseFile(fs, "/input.xlsx"))).toEqual(input);
  } finally { await engine.dispose(); await fs.destroy?.(); }
});
it("retains typed dynamic spill results through independent XLSX reads", async () => {
  const input = await readXlsx(await readFile(new URL("./fixtures/dynamic-array-resize.xlsx", import.meta.url)), context);
  const expression = '={"001",TRUE,#N/A}';
  const book = recalculateWorkbook({ ...input, sheets: input.sheets.map(sheet => ({ ...sheet,
    formulaGroups: sheet.formulaGroups!.map(group => ({ ...group, expression })),
    cells: sheet.cells.map(cell => cell.formula ? { ...cell, formula: expression } : cell)
  })) }, context, true);
  const bytes = await createXlsxWriter("2008")(book, [], context), independent = read(bytes).Sheets.Sheet1!;
  expect(independent.A1).toMatchObject({ t: "s", v: "001", F: "A1:C1" });
  expect(independent.B1).toMatchObject({ t: "b", v: true, F: "A1:C1" });
  expect(independent.C1).toMatchObject({ t: "e", v: 42, F: "A1:C1" });
  const restored = await readXlsx(bytes, context);
  expect(restored.sheets[0]!.cells.filter(cell => cell.formulaGroup).map(cell => cell.value)).toEqual([
    { kind: "string", value: "001" }, { kind: "boolean", value: true }, { kind: "error", value: "#N/A" }
  ]);
});
