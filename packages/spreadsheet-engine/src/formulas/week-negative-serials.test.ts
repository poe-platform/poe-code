import { describe, expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

describe.each(["1900", "1904"] as const)("week functions in the %s date system", dateSystem => {
  function calculate(formula: string) {
    return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
  }

  describe.each([
    ["WEEKDAY", [undefined, 1, 2, 3, 11, 12, 13, 14, 15, 16, 17]],
    ["WEEKNUM", [undefined, 1, 2, 11, 12, 13, 14, 15, 16, 17, 21, 150]]
  ] as const)("%s", (name, methods) => {
    // IronCalc cbb40012a4e3a69a989058ce0e24e17438668522 Excel oracle:
    // DATE_AND_TIME/WEEKDAY_WEEKNUM_ISOWEEKNUM.xlsx, WEEKDAY row 12 and WEEKNUM row 14.
    it.each([-1, -0.5, -0.000001, -1462])("rejects negative serial %s with every supported return type", serial => {
      for (const method of methods) {
        const formula = `=${name}(${serial}${method === undefined ? "" : `,${method}`})`;
        expect(calculate(formula), formula).toEqual({ kind: "error", value: "#NUM!" });
      }
    });

    it.each(["#DIV/0!", "#N/A", "#REF!", "#VALUE!"])("propagates %s from either argument", value => {
      expect(calculate(`=${name}(${value},2)`)).toEqual({ kind: "error", value });
      expect(calculate(`=${name}(46023,${value})`)).toEqual({ kind: "error", value });
      expect(calculate(`=${name}(-1,${value})`)).toEqual({ kind: "error", value });
    });
  });

  it.each([
    ["=WEEKDAY(DATE(2026,1,1))", 5],
    ["=WEEKDAY(DATE(2026,1,1),2)", 4],
    ["=WEEKDAY(DATE(2026,1,1),3)", 3],
    ["=WEEKDAY(DATE(2026,1,1),14)", 1],
    ["=WEEKNUM(DATE(2026,1,1))", 1],
    ["=WEEKNUM(DATE(2021,1,1),2)", 1],
    ["=WEEKNUM(DATE(2021,1,1),21)", 53],
    ["=WEEKNUM(DATE(2021,1,1),150)", 53],
    ["=YEAR(-1)", dateSystem === "1900" ? 1899 : 1903],
    ["=WEEKNUM(0)", dateSystem === "1900" ? 53 : 1],
    ["=WEEKNUM(1)", 1],
    ["=WEEKNUM(59)", dateSystem === "1900" ? 9 : 10],
    ["=WEEKDAY(61)", dateSystem === "1900" ? 5 : 4],
    ["=WEEKNUM(61)", dateSystem === "1900" ? 9 : 10]
  ] as const)("preserves %s", (formula, value) => {
    expect(calculate(formula)).toEqual({ kind: "number", value });
  });

  it("saves negative-serial errors and positive controls as XLSX formula caches", async () => {
    const serials = [-1, dateSystem === "1900" ? 46023 : 44561];
    const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Checks", cells: serials.flatMap((value, row) => [
      { row, column: 0, value: { kind: "number", value } },
      ...["WEEKDAY", "WEEKNUM"].map((name, column) => ({
        row, column: column + 1, formula: `=${name}(A${row + 1})`, value: { kind: "blank" as const }
      }))
    ]) }] };
    const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    const calculated = recalculateWorkbook(input, context, true);
    const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
    expect(saved.dateSystem).toBe(dateSystem);
    for (const cell of input.sheets[0]!.cells) {
      const value = !cell.formula ? cell.value : cell.row === 0
        ? { kind: "error", value: "#NUM!" } : { kind: "number", value: cell.column === 1 ? 5 : 1 };
      expect(saved.sheets[0]!.cells.find(result => result.row === cell.row && result.column === cell.column))
        .toMatchObject({ row: cell.row, column: cell.column, value,
          ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
    }
  });
});
