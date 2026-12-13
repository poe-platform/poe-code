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

// A3:C3 reduces Excel's cached error_broadcast.xlsx E83:G83 from IronCalc
// cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/INFORMATION.
// The fixture has empty caches and explicit array ranges; other rows are controls.
it("broadcasts EXACT arrays and preserves typed caches, formulas, ranges and inputs on reload", async () => {
  const input = await readFile(new URL("./fixtures/exact-arrays.xlsx", import.meta.url));
  let book = await readXlsx(input, context);
  const original = structuredClone(book);
  for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(cell.value).toEqual({ kind: "blank" });
  }
  const expected = {
    A3: true, B3: false, C3: "#N/A",
    A5: true, B5: false, C5: true,
    A7: true, B7: false, A8: false, B8: true, A10: true
  };
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output).Sheets.Exact!;
    for (const [address, value] of Object.entries(expected)) {
      expect(saved[address], address).toMatchObject({
        t: value === "#N/A" ? "e" : "b", v: value === "#N/A" ? 42 : value
      });
    }
    expect(saved.A3).toMatchObject({ f: 'EXACT({"abc","x"},A1:C1)', F: "A3:C3" });
    expect(saved.A5).toMatchObject({ f: 'EXACT({"abc","x","ghi"},A1:C1)', F: "A5:C5" });
    expect(saved.A7).toMatchObject({ f: 'EXACT({"abc","x"},{"abc";"x"})', F: "A7:B8" });
    expect(saved.A10).toMatchObject({ f: 'EXACT("abc","abc")' });
    book = await readXlsx(output, context);
    expect(book.sheets[0]!.formulaGroups).toEqual(original.sheets[0]!.formulaGroups);
    for (const column of [0, 1, 2]) {
      expect(book.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === column)?.value)
        .toEqual(original.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === column)?.value);
    }
    expect(book.sheets[0]!.cells).toHaveLength(14);
  }
});

it.each([
  ['=EXCEL.EXACT({"abc","ABC"},{"abc";"ABC"})', [[true, false], [false, true]]],
  ['=EXCEL.EXACT({"a";"b"},{"a";"b";"c"})', [[true], [true], ["#N/A"]]],
  ['=EXCEL.EXACT({0.3333333333333333,1},{"0.333333333333333"})', [[true, false]]],
  ['=EXACT({"a","b"},{"a";"b"})', [["#VALUE!", "#VALUE!"], ["#VALUE!", "#VALUE!"]]]
] as const)("retains dialect and scalar semantics: %s", (expression, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "S", cells: [], formulaGroups: [
    { id: "a", kind: "array", expression, arrayStringLiterals: true,
      range: { startRow: 0, endRow: expected.length - 1, startColumn: 0, endColumn: expected[0].length - 1 } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells).toHaveLength(expected.length * expected[0].length);
  for (const cell of book.sheets[0]!.cells) {
    const value = expected[cell.row]![cell.column]!;
    expect(cell.value).toEqual({ kind: typeof value === "boolean" ? "boolean" : "error", value });
  }
});
