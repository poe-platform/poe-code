import { readFileSync } from "node:fs";
import { expect, it } from "vitest";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { createEngine } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { csvFormat } from "@poe-code/spreadsheet-format-csv";
import { xlsxFormat } from "@poe-code/spreadsheet-format-xlsx";
import { xlsFormat } from "./index.js";
import { readBiffRecords, readCfb } from "./biff-binary.js";
import { createBiffWriter, readBiff } from "./biff.js";
import { BiffFormulaWriter } from "./biff-write-formulas.js";

const context = { limits: defaultSsconvertLimits, signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" }, own() {} };
const book = { sheets: [{ id: "s", name: "Data", cells: [] }] };

it.each([7, 8] as const)("writes Excel aliases as native functions and macros in BIFF%i", revision => {
  const writer = new BiffFormulaWriter(book, revision, context);
  for (const [alias, native, suffix] of [
    ["EXCEL.IF(A1>0,7,9)", "IF(A1>0,7,9)", [0x42, 3, 1, 0]],
    ["EXCEL.DATE(2024,2,29)", "DATE(2024,2,29)", [0x41, 65, 0]],
    ["EXCEL.COUNT(A1:B1)", "COUNT(A1:B1)", [0x42, 1, 0, 0]],
    ["EXCEL.IFERROR(1/0,13)", "IFERROR(1/0,13)", [0x42, 3, 255, 0]],
    ["EXCEL.T.INV.2T(0.5,10)", "TINV(0.5,10)", [0x41, 0x4c, 1]]
  ] as const) {
    const result = writer.compile("=" + alias, "s", 0, 1);
    expect([...result.tokens.slice(-suffix.length)], alias).toEqual(suffix);
    expect(result.tokens, alias).toEqual(writer.compile("=" + native, "s", 0, 1).tokens);
    expect(result.diagnostics).toEqual([]);
  }
  expect(writer.externNames).toEqual([]);
  expect(writer.macroNames).toEqual(["_xlfn.IFERROR"]);
});

it("keeps unregistered Excel-prefixed and custom functions as add-ins", () => {
  const writer = new BiffFormulaWriter(book, 8, context);
  for (const name of ["EXCEL.SUM", "EXCEL.CUSTOM", "CUSTOM.IF", "MYFUNCTION"]) {
    const { tokens } = writer.compile(`=${name}(1)`, "s", 0, 0);
    expect(tokens[0]).toBe(0x39);
    expect([...tokens.slice(-4)]).toEqual([0x42, 2, 255, 0]);
  }
  expect(writer.externNames).toEqual(["EXCEL.SUM", "EXCEL.CUSTOM", "CUSTOM.IF", "MYFUNCTION"]);
  expect(writer.macroNames).toEqual([]);
});

// OpenPyXL input and Gnumeric 1.12.56 native XLS control; independently
// recalculated in Gnumeric and LibreOffice 24.2.7 with these exact values.
it.each(["biff-minimal.xlsx", "biff-minimal.csv", "biff-minimal-native.xls"])(
  "preserves native formula records and recalculation after importing %s", async filename => {
    const engine = createEngine({ formats: [csvFormat, xlsxFormat, xlsFormat] });
    try {
      const bytes = readFileSync(new URL(`./fixtures/biff-excel-aliases/${filename}`, import.meta.url));
      const imported = await engine.readWorkbook({ kind: "stream", filename, source: [bytes] }, {}, context);
      const originalFormulas = imported.sheets[0]!.cells.map(cell => cell.formula);
      for (const input of [1, -1]) {
        const updated = { ...imported, sheets: imported.sheets.map(sheet => ({ ...sheet,
          cells: sheet.cells.map(cell => cell.row === 0 && cell.column === 0
            ? { ...cell, value: { kind: "number" as const, value: input } } : cell)
        })) };
        const expected = [input, input > 0 ? 7 : 9, 45351, 2, 13, 8, 45352];
        const calculated = recalculateWorkbook(updated, context, true);
        expect(calculated.sheets[0]!.cells.map(cell => cell.value)).toEqual(
          expected.map(value => ({ kind: "number", value })));
        const output = await createBiffWriter(8)(calculated, [], context);
        const records = readBiffRecords(readCfb(output, context).get("Workbook")!, context);
        expect(records.filter(record => record.opcode === 0x23)).toEqual([]); // EXTERNNAME
        const names = records.filter(record => record.opcode === 0x18); // NAME
        const macroIndex = names.findIndex(record => new TextDecoder("utf-16le")
          .decode(record.data.bytes.subarray(15, 15 + record.data.u8(3) * 2)) === "_xlfn.IFERROR");
        expect(macroIndex).toBeGreaterThanOrEqual(0);
        const formulas = records.filter(record => record.opcode === 6);
        expect(formulas).toHaveLength(6);
        for (const [index, suffix] of [[0, [0x42, 3, 1, 0]], [1, [0x41, 65, 0]],
          [2, [0x42, 1, 0, 0]], [3, [0x42, 3, 255, 0]], [4, [0x42, 1, 4, 0]]] as const) {
          const record = formulas[index]!;
          const tokens = record.data.bytes.subarray(22, 22 + record.data.u16(20));
          expect([...tokens.slice(-suffix.length)]).toEqual(suffix);
          expect(tokens[0]).not.toBe(0x39); // NameX add-in reference
          if (index === 3) expect([...tokens.subarray(0, 5)]).toEqual([0x23, macroIndex + 1, 0, 0, 0]);
        }
        const reopened = recalculateWorkbook(await readBiff(output, context), context, true);
        expect(reopened.sheets[0]!.cells.map(cell => cell.value)).toEqual(
          expected.map(value => ({ kind: "number", value })));
      }
      expect(imported.sheets[0]!.cells.map(cell => cell.formula)).toEqual(originalFormulas);
    } finally { await engine.dispose(); }
  }
);
