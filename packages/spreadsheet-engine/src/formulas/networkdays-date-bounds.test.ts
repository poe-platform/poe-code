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

describe.each([
  ["1900", 2958465], ["1904", 2957003]
] as const)("NETWORKDAYS date bounds in the %s date system", (dateSystem, lastDay) => {
  function calculate(formula: string) {
    return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: [
      { row: 0, column: 0, formula, value: { kind: "blank" } }
    ] }] }, context, true).sheets[0]!.cells[0]!.value;
  }

  describe.each(["NETWORKDAYS", "NETWORKDAYS.INTL"])("%s", name => {
    it.each([1, 100000000, Number.MAX_VALUE])("rejects either endpoint %s days beyond the final day", extra => {
      expect(calculate(`=${name}(${lastDay + extra},${lastDay})`)).toEqual({ kind: "error", value: "#NUM!" });
      expect(calculate(`=${name}(${lastDay},${lastDay + extra})`)).toEqual({ kind: "error", value: "#NUM!" });
    });

    it.each([[0, 0, 1], [-1, 0, 2], [0, -1, -2]])("counts valid final-day ranges %s to %s", (start, end, value) => {
      expect(calculate(`=${name}(${lastDay + start},${lastDay + end})`)).toEqual({ kind: "number", value });
    });

    it.each(["1/0", "NA()", '"invalid"'])("preserves endpoint error handling for %s", input => {
      const value = input === "1/0" ? "#DIV/0!" : input === "NA()" ? "#N/A" : "#VALUE!";
      expect(calculate(`=${name}(${input},${lastDay})`)).toEqual({ kind: "error", value });
      expect(calculate(`=${name}(${lastDay},${input})`)).toEqual({ kind: "error", value });
    });

    it("preserves holidays and holiday errors on the final day", () => {
      const weekend = name.endsWith(".INTL") ? "1," : "";
      expect(calculate(`=${name}(${lastDay},${lastDay},${weekend}{${lastDay}})`))
        .toEqual({ kind: "number", value: 0 });
      expect(calculate(`=${name}(${lastDay},${lastDay},${weekend}{#DIV/0!})`))
        .toEqual({ kind: "error", value: "#DIV/0!" });
    });
  });

  it("validates endpoints before the all-weekend shortcut", () => {
    expect(calculate(`=NETWORKDAYS.INTL(${lastDay},${lastDay + 1},"1111111")`))
      .toEqual({ kind: "error", value: "#NUM!" });
  });

  // Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
  // xlsx/tests/calc_tests/DATE_AND_TIME/NETWORKDAYS_NETWORKDAYS.INTL.xlsx, Sheet1!C55:D55.
  it("saves NUM caches for invalid endpoints while preserving live formulas and numeric inputs", async () => {
    const book: Workbook = { dateSystem, sheets: [{ id: "s", name: "Checks", cells:
      [[lastDay, lastDay + 1], [lastDay + 1, lastDay], [lastDay, lastDay]].flatMap(([start, end], index) => [
        { row: index + 1, column: 0, value: { kind: "number", value: start! } },
        { row: index + 1, column: 1, value: { kind: "number", value: end! } },
        ...["NETWORKDAYS", "NETWORKDAYS.INTL"].map((name, column) => ({
          row: index + 1, column: column + 2, formula: `=${name}(A${index + 2},B${index + 2})`,
          value: { kind: "blank" as const }
        }))
      ])
    }] };
    const input = await readXlsx(await createXlsxWriter("2008")(book, [], context), context);
    const calculated = recalculateWorkbook(input, context, true);
    const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
    expect(saved.dateSystem).toBe(dateSystem);
    for (const cell of input.sheets[0]!.cells) {
      const value = cell.formula ? cell.row === 3 ? { kind: "number", value: 1 } : { kind: "error", value: "#NUM!" } : cell.value;
      expect(saved.sheets[0]!.cells.find(savedCell => savedCell.row === cell.row && savedCell.column === cell.column))
        .toMatchObject({ row: cell.row, column: cell.column, value,
          ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
    }
  });
});
