import { readFile } from "node:fs/promises";
import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(["LINEST", "LOGEST"])("returns zero standard errors and undefined F for zero-df %s", name => {
  const formula = `${name}({2;4;7},{1,10;2,15;3,25},TRUE,TRUE)`;
  const statistics = [[2, 1, 0], [2, 2, 0], [2, 3, 0], [3, 2, 0], [4, 1, "#NUM!"], [4, 2, 0]] as const;
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells:
    statistics.map(([row, column], index) => ({
      row: index, column: 0, formula: `=INDEX(${formula},${row},${column})`, value: { kind: "blank" as const }
    }))
  }] }, context, true);
  expect(calculated.sheets[0]!.cells.map(cell => cell.value)).toEqual(statistics.map(([, , value]) => ({
    kind: typeof value === "number" ? "number" : "error", value
  })));
});

// Original Excel caches, IronCalc cbb40012; see fixtures/ironcalc-regression-NOTICE.md.
it.each([["LINEST", 55], ["LOGEST", 49]] as const)("preserves %s zero-df matrices and XLSX metadata", async (name, start) => {
  const excel = read(await readFile(new URL("./fixtures/ironcalc-regression-linest-logest.xlsx", import.meta.url)));
  const reference = excel.Sheets[name]!;
  const formula = reference[`F${start}`]!.f!.split(" ").join("");
  const source = utils.book_new(), sheet = utils.aoa_to_sheet([[0]]);
  utils.sheet_set_array_formula(sheet, "A1:C5", formula);
  sheet.E1 = { t: "n", v: -1, f: `INDEX(${formula},2,1)` };
  sheet.E2 = { t: "n", v: -1, f: `INDEX(${formula},3,2)` };
  sheet.E3 = { t: "n", v: -1, f: `INDEX(${formula},4,1)` };
  sheet.E4 = { t: "n", v: -1, f: `INDEX(${formula},4,2)` };
  sheet["!ref"] = "A1:E5";
  utils.book_append_sheet(source, sheet, name);
  const imported = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  const calculated = recalculateWorkbook(imported, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const saved = read(bytes).Sheets[name]!, restored = await readXlsx(bytes, context);
  expect(calculated.sheets[0]!.formulaGroups).toEqual(imported.sheets[0]!.formulaGroups);
  expect(restored.sheets[0]!.formulaGroups).toEqual(imported.sheets[0]!.formulaGroups);
  expect(saved.A1!.f).toBe(formula);
  for (let row = 0; row < 5; row++) for (let column = 0; column < 3; column++) {
    const expected = reference[utils.encode_cell({ r: start - 1 + row, c: 5 + column })]!;
    const address = utils.encode_cell({ r: row, c: column }), actual = saved[address]!;
    expect(actual.F, address).toBe("A1:C5");
    expect(actual.t, address).toBe(expected.t);
    if (expected.t === "n") expect(actual.v, address).toBeCloseTo(expected.v as number, 12);
    else expect(actual.v, address).toBe(expected.v);
  }
  for (const [scalar, array] of [["E1", "A2"], ["E2", "B3"], ["E3", "A4"], ["E4", "B4"]] as const) {
    expect(saved[scalar]!).toMatchObject({ t: saved[array]!.t, v: saved[array]!.v, f: sheet[scalar]!.f });
  }
});

it("preserves every positive-df LINEST statistic", () => {
  // Exact rational least-squares solution for the same design with a fourth observation.
  const expected = [
    [-1 / 107, 295 / 107, -103 / 107],
    [Math.sqrt(320) / 107, Math.sqrt(12592) / 107, Math.sqrt(10256) / 107],
    [15601 / 15729, Math.sqrt(32 / 107), "#N/A"],
    [15601 / 256, 1, "#N/A"],
    [15601 / 428, 32 / 107, "#N/A"]
  ];
  const calculated = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells:
    expected.flatMap((values, row) => values.map((_value, column) => ({
      row, column, formula: `=INDEX(LINEST({2;4;7;10},{1,10;2,15;3,25;4,27},TRUE,TRUE),${row + 1},${column + 1})`,
      value: { kind: "blank" as const }
    })))
  }] }, context, true);
  for (const cell of calculated.sheets[0]!.cells) {
    const value = expected[cell.row]![cell.column]!;
    expect(cell.value).toEqual(typeof value === "number"
      ? { kind: "number", value: expect.closeTo(value, 10) }
      : { kind: "error", value });
  }
});
