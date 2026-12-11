import { describe, expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CellValue, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/WORKDAY_NETWORKDAYS_issue_624.xlsx,
// rows 7:9 and 16:18 contain omitted arguments with typed #N/A caches.
describe.each(["1900", "1904"] as const)("workday omissions in %s workbooks", dateSystem => {
  function calculate(formula: string) {
    return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Calendar", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } },
      { row: 0, column: 1, value: { kind: "blank" } }
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
  }

  describe.each(["WORKDAY", "EXCEL.WORKDAY", "WORKDAY.INTL", "NETWORKDAYS", "NETWORKDAYS.INTL"])("%s", name => {
    const second = name.startsWith("NETWORKDAYS") ? 45667 : 65;

    it.each([`,${second}`, "45658,", ","])("returns NA for omitted required arguments: %s", args => {
      expect(calculate(`=${name}(${args})`)).toEqual({ kind: "error", value: "#N/A" });
      expect(calculate(`=ERROR.TYPE(${name}(${args}))`)).toEqual({ kind: "number", value: 7 });
    });

    it.each(["", "45658"])("returns NA for too few arguments: %s", args => {
      expect(calculate(`=${name}(${args})`)).toEqual({ kind: "error", value: "#N/A" });
    });

    it.each(["B1", "C1"])("coerces a blank reference %s like explicit zero", reference => {
      expect(calculate(`=${name}(${reference},${second})`)).toEqual(calculate(`=${name}(0,${second})`));
      expect(calculate(`=${name}(45658,${reference})`)).toEqual(calculate(`=${name}(45658,0)`));
    });

    it("allows omitted optional arguments", () => {
      expect(calculate(`=${name}(45658,${second},)`)).toEqual(calculate(`=${name}(45658,${second})`));
      if (name.endsWith(".INTL")) {
        expect(calculate(`=${name}(45658,${second},,)`)).toEqual(calculate(`=${name}(45658,${second})`));
      }
    });
  });

  it("preserves formulas, input types, date system and typed caches through XLSX recalculation", async () => {
    const cases: [string, CellValue][] = [
      ...["WORKDAY", "EXCEL.WORKDAY", "WORKDAY.INTL", "NETWORKDAYS", "NETWORKDAYS.INTL"].flatMap(name => {
        const second = name.startsWith("NETWORKDAYS") ? "B1" : "C1";
        return [`,${second}`, "A1,", ","].map(args =>
          [`=${name}(${args})`, { kind: "error", value: "#N/A" }] as [string, CellValue]);
      }),
      ["=NETWORKDAYS(A1,B1)", { kind: "number", value: 8 }],
      ["=NETWORKDAYS.INTL(A1,B1)", { kind: "number", value: 8 }],
      ["=WORKDAY(A1,0)", { kind: "number", value: 45658 }],
      ["=EXCEL.WORKDAY(A1,0)", { kind: "number", value: 45658 }],
      ["=WORKDAY.INTL(A1,0)", { kind: "number", value: 45658 }],
      ["=WORKDAY(A1,F1)", { kind: "number", value: 45658 }],
      ["=EXCEL.WORKDAY(A1,F1)", { kind: "number", value: 45658 }],
      ["=WORKDAY.INTL(A1,F1)", { kind: "number", value: 45658 }]
    ];
    const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Calendar", cells: [
      { row: 0, column: 0, value: { kind: "number", value: 45658 } },
      { row: 0, column: 1, value: { kind: "number", value: 45667 } },
      { row: 0, column: 2, value: { kind: "number", value: 65 } },
      { row: 0, column: 3, value: { kind: "string", value: "45658" } },
      { row: 0, column: 4, value: { kind: "boolean", value: false } },
      ...cases.map(([formula], index) => ({
        row: index + 1, column: 0, formula, value: { kind: "blank" as const }
      }))
    ] }] };
    const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    const calculated = recalculateWorkbook(input, context, true);
    const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
    expect(saved.dateSystem).toBe(dateSystem);
    for (const cell of input.sheets[0]!.cells) {
      const value = cell.formula ? cases[cell.row - 1]![1] : cell.value;
      expect(saved.sheets[0]!.cells.find(savedCell => savedCell.row === cell.row && savedCell.column === cell.column))
        .toMatchObject({ row: cell.row, column: cell.column, value,
          ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
    }
  });
});
