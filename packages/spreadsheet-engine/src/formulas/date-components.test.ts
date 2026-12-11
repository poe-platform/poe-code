import { describe, expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 100000, outputBytes: 100000, cells: 100, sheets: 1, operations: 10000 }
};

// Excel's DATE_around_1900.xlsx caches DAY(0)=0 and MONTH(0)=1;
// TEXT(0) and TEXT(60) establish January 0 and February 29, 1900.
it.each([
  [0, 0, 1, 1900], [0.5, 0, 1, 1900], [0.999999, 0, 1, 1900],
  [1, 1, 1, 1900], [59, 28, 2, 1900], [59.999999, 28, 2, 1900],
  [60, 29, 2, 1900], [60.5, 29, 2, 1900], [60.999999, 29, 2, 1900],
  [61, 1, 3, 1900], [45351, 29, 2, 2024]
])("extracts Excel calendar components from serial %s", (serial, day, month, year) => {
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Dates", cells:
    ["DAY", "MONTH", "YEAR"].map((name, row) => ({
      row, column: 0, formula: `=${name}(${serial})`, value: { kind: "blank" as const }
    }))
  }] }, context, true);
  expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(
    [day, month, year].map(value => ({ kind: "number", value }))
  );
});

it.each([
  [0, 1, 1, 1904], [0.999999, 1, 1, 1904], [1, 2, 1, 1904], [59, 29, 2, 1904],
  [60, 1, 3, 1904], [60.999999, 1, 3, 1904], [61, 2, 3, 1904]
])("preserves the 1904 calendar for serial %s", (serial, day, month, year) => {
  const output = recalculateWorkbook({ dateSystem: "1904", sheets: [{ id: "s", name: "Dates", cells:
    ["DAY", "MONTH", "YEAR"].map((name, row) => ({
      row, column: 0, formula: `=${name}(${serial})`, value: { kind: "blank" as const }
    }))
  }] }, context, true);
  expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(
    [day, month, year].map(value => ({ kind: "number", value }))
  );
});

it.each(["DAY", "MONTH", "YEAR"])("preserves %s argument errors", name => {
  const output = recalculateWorkbook({ sheets: [{ id: "s", name: "Dates", cells:
    ["1/0", '"not a date"', "2147483647"].map((argument, row) => ({
      row, column: 0, formula: `=${name}(${argument})`, value: { kind: "blank" as const }
    }))
  }] }, context, true);
  expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(
    ["#DIV/0!", "#VALUE!", "#NUM!"].map(value => ({ kind: "error", value }))
  );
});

// IronCalc cbb40012a4e3a69a989058ce0e24e17438668522 Excel caches:
// DATE_DAY_MONTH_YEAR.xlsx row 6 and DATE_excel_1904.xlsx rows 6/9.
describe.each(["1900", "1904"] as const)("negative date components in %s", dateSystem => {
  it.each([-1, -0.1, -0.000001, -1462])("rejects serial %s", serial => {
    const output = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Dates", cells:
      ["DAY", "MONTH", "YEAR"].map((name, row) => ({
        row, column: 0, formula: `=${name}(${serial})`, value: { kind: "blank" as const }
      }))
    }] }, context, true);
    expect(output.sheets[0]!.cells.map(cell => cell.value)).toEqual(
      Array.from({ length: 3 }, () => ({ kind: "error", value: "#NUM!" }))
    );
  });
});
