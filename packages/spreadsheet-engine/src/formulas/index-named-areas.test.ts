import { expect, it } from "vitest";
import { read, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([30, 75])("selects named reference areas and preserves live XLSX formulas with B3=%s", async amount => {
  const formulas = [
    ["INDEX(multi,2,1,2)", amount], ["INDEX(multi,1,2,1)", 10],
    ["INDEX((A1:B2,B2:C3),2,1,2)", amount], ["SUM(multi)", 553 + amount],
    ["INDEX(multi,1,1,0)", "#REF!"], ["INDEX(multi,1,1,3)", "#REF!"],
    ["INDEX(multi,1,1,-1)", "#REF!"], ["INDEX(alias,2,1,2)", amount],
    ["SUM(INDEX(multi,0,1,2))", 20 + amount], ["ROW(INDEX(multi,2,1,2))", 3],
    ["INDEX(values,2,2)", 4], ["INDEX(failure,1,1)", "#DIV/0!"],
    ["INDEX(scalar,1,1)", "#REF!"]
  ] as const;
  const input = write({ SheetNames: ["Checks"], Sheets: { Checks: {
    "!ref": "A1:E13",
    ...Object.fromEntries([[1, 10, 100], [2, 20, 200], [3, amount, 300]].flatMap((row, r) =>
      row.map((v, c) => [String.fromCharCode(65 + c) + (r + 1), { t: "n", v }]))),
    ...Object.fromEntries(formulas.map(([f], row) => [`E${row + 1}`, { t: "n", v: 0, f }]))
  } }, Workbook: { Names: [
    { Name: "multi", Ref: "'Checks'!$A$1:$B$2,'Checks'!$B$2:$C$3" },
    { Name: "alias", Ref: "multi" }, { Name: "values", Ref: "{1,2;3,4}" },
    { Name: "failure", Ref: "1/0" }, { Name: "scalar", Ref: "7" }
  ] } }, { type: "buffer", bookType: "xlsx" });
  const book = await readXlsx(input, context);
  const calculated = recalculateWorkbook({ ...book, sheets: [{ ...book.sheets[0]!, formulaGroups: [{
    id: "selected-area", kind: "array", expression: "=EXCEL.INDEX(multi,0,0,2)",
    range: { startRow: 14, endRow: 15, startColumn: 4, endColumn: 5 }
  }] }] }, context, true);
  for (const [row, [, expected]] of formulas.entries()) {
    expect(calculated.sheets[0]!.cells.find(cell => cell.column === 4 && cell.row === row)!.value)
      .toEqual({ kind: typeof expected === "number" ? "number" : "error", value: expected });
  }
  const output = await createXlsxWriter("2008")(calculated, [], context);
  const exported = read(output, { cellFormula: true });
  for (const [row, [formula]] of formulas.entries()) expect(exported.Sheets.Checks![`E${row + 1}`]!.f).toBe(formula);
  expect(exported.Sheets.Checks!.E15).toMatchObject({ t: "n", v: 20, F: "E15:F16" });
  expect(exported.Sheets.Checks!.F15).toMatchObject({ t: "n", v: 200, F: "E15:F16" });
  expect(exported.Sheets.Checks!.E16).toMatchObject({ t: "n", v: amount, F: "E15:F16" });
  expect(exported.Sheets.Checks!.F16).toMatchObject({ t: "n", v: 300, F: "E15:F16" });
  expect(exported.Workbook!.Names).toEqual(expect.arrayContaining(read(input).Workbook!.Names!));
  const reopened = recalculateWorkbook(await readXlsx(output, context), context, true);
  expect(reopened.sheets[0]!.cells.map(cell => cell.value)).toEqual(calculated.sheets[0]!.cells.map(cell => cell.value));
});
