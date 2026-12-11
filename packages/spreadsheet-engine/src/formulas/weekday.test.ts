import { describe, expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/WEEKDAY_WEEKNUM_ISOWEEKNUM.xlsx,
// WEEKDAY!B11:K11,Q11:S11 and B13:K13,Q13:S13 (TRUE and numeric 1).
const methods = ["1", "2", "3", "11", "12", "13", "14", "15", "16", "17", "TRUE", "1.999", ""];
const sunday = [1, 7, 6, 7, 6, 5, 4, 3, 2, 1, 1, 1, 1];
const thursday = [5, 4, 3, 4, 3, 2, 1, 7, 6, 5, 5, 5, 5];

function workbook(dateSystem: "1900" | "1904", input: Cell["value"]): Workbook {
  return { dateSystem, sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, value: input },
    ...methods.map((method, index) => ({ row: 0, column: index + 1,
      formula: `=WEEKDAY(A1${method ? `,${method}` : ""})`, value: { kind: "blank" as const } }))
  ] }] };
}

describe("WEEKDAY Excel serial numbering", () => {
  it.each([
    ["1900", 0, [7, 6, 5, 6, 5, 4, 3, 2, 1, 7, 7, 7, 7]],
    ["1900", 1, sunday],
    ["1900", 1.9999999, sunday],
    ["1900", 59, [3, 2, 1, 2, 1, 7, 6, 5, 4, 3, 3, 3, 3]],
    ["1900", 59.9999999, [3, 2, 1, 2, 1, 7, 6, 5, 4, 3, 3, 3, 3]],
    ["1900", 60, [4, 3, 2, 3, 2, 1, 7, 6, 5, 4, 4, 4, 4]],
    ["1900", 60.9999999, [4, 3, 2, 3, 2, 1, 7, 6, 5, 4, 4, 4, 4]],
    ["1900", 61, thursday],
    ["1900", 46023, thursday],
    ["1904", 0, [6, 5, 4, 5, 4, 3, 2, 1, 7, 6, 6, 6, 6]],
    ["1904", 1, [7, 6, 5, 6, 5, 4, 3, 2, 1, 7, 7, 7, 7]],
    ["1904", 59, [2, 1, 0, 1, 7, 6, 5, 4, 3, 2, 2, 2, 2]],
    ["1904", 60, [3, 2, 1, 2, 1, 7, 6, 5, 4, 3, 3, 3, 3]],
    ["1904", 61, [4, 3, 2, 3, 2, 1, 7, 6, 5, 4, 4, 4, 4]],
    ["1904", 44561, thursday]
  ] as const)("uses %s serial %s for every return type", (dateSystem, serial, expected) => {
    const output = recalculateWorkbook(workbook(dateSystem, { kind: "number", value: serial }), context, true);
    expect(output.sheets[0]!.cells.slice(1).map(cell => cell.value))
      .toEqual(expected.map(value => ({ kind: "number", value })));
  });

  it.each(["1900", "1904"] as const)("preserves numeric and boolean inputs and formula caches through %s XLSX", async dateSystem => {
    for (const value of [{ kind: "number", value: 1 }, { kind: "boolean", value: true }] as const) {
      const input = await readXlsx(await createXlsxWriter("2008")(workbook(dateSystem, value), [], context), context);
      const calculated = recalculateWorkbook(input, context, true);
      const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
      expect(saved.dateSystem).toBe(dateSystem);
      expect(saved.sheets[0]!.cells[0]!.value).toEqual(value);
      const expected = dateSystem === "1900" ? sunday : [7, 6, 5, 6, 5, 4, 3, 2, 1, 7, 7, 7, 7];
      for (const [index, cell] of saved.sheets[0]!.cells.slice(1).entries()) {
        expect(cell).toMatchObject({ formula: input.sheets[0]!.cells[index + 1]!.formula,
          value: { kind: "number", value: expected[index] },
          cachedResult: { kind: "number", value: expected[index] }, formulaDirty: false });
      }
    }
  });

  it.each([0, 4, 10, 18])("rejects invalid return type %s even for the fictitious leap day", method => {
    const book: Workbook = { sheets: [{ id: "s", name: "Checks", cells: [
      { row: 0, column: 0, formula: `=WEEKDAY(60,${method})`, value: { kind: "blank" } }
    ] }] };
    expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value)
      .toEqual({ kind: "error", value: "#NUM!" });
  });
});
