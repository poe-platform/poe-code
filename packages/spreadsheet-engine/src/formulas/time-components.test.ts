import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel caches #NUM! in Sheet1!F47:H49 of IronCalc's TIME_HOUR_MINUTE_SECOND.xlsx:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/DATE_AND_TIME/TIME_HOUR_MINUTE_SECOND.xlsx
it.each(["1900", "1904"] as const)("validates time components before normalizing serials in the %s calendar", dateSystem => {
  const cases = [
    ["-0.5", ["#NUM!", "#NUM!", "#NUM!"]],
    ["-1", ["#NUM!", "#NUM!", "#NUM!"]],
    ["-1e-7", ["#NUM!", "#NUM!", "#NUM!"]],
    ['"-0.5"', ["#NUM!", "#NUM!", "#NUM!"]],
    ["0.5", [12, 0, 0]],
    ["0", [0, 0, 0]],
    ["-0", [0, 0, 0]],
    ["1.5", [12, 0, 0]],
    ["1e-7", [0, 0, 0]],
    ['"13:14:15"', [13, 14, 15]],
    ['"1:14:15 PM"', [13, 14, 15]],
    ['"28-Nov-2026 13:14:15"', [13, 14, 15]],
    ["2147483647", ["#NUM!", "#NUM!", "#NUM!"]],
    ['"invalid"', ["#VALUE!", "#VALUE!", "#VALUE!"]],
    ["1/0", ["#DIV/0!", "#DIV/0!", "#DIV/0!"]]
  ] as const;
  const book = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Times", cells:
    cases.flatMap(([input], row) => ["HOUR", "MINUTE", "SECOND"].map((name, column) => ({
      row, column, formula: `=${name}(${input})`, value: { kind: "blank" as const }
    })))
  }] }, context, true);
  expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(cases.flatMap(([, values]) =>
    values.map(value => ({ kind: typeof value === "number" ? "number" : "error", value }))));
});

it("preserves XLSX inputs and live time formulas while saving Excel-compatible caches", async () => {
  const input = await readFile(new URL("./fixtures/time-components.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(15);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (let row = 2; row <= 6; row++) {
    expect(after[`A${row}`]).toMatchObject({ t: "n", v: before[`A${row}`]!.v });
    for (const column of ["B", "C", "D"]) {
      const address = `${column}${row}`;
      expect(after[address]!.f).toBe(before[address]!.f);
      expect(after[address]).toMatchObject(row <= 4
        ? { t: "e", v: 36 } // #NUM!
        : { t: "n", v: row === 5 && column === "B" ? 12 : 0 });
    }
  }
});
