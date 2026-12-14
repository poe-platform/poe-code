import { read } from "@e965/xlsx";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { expect, it } from "vitest";
import { createXlsxWriter } from "./xlsx.js";

it("exports native DATE using its standard XLSX name with the installed engine", async () => {
  const context = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const book = recalculateWorkbook({ sheets: [{ id: "dates", name: "Dates", cells: [
    { row: 0, column: 0, formula: '=DATE("2024",2,29)', value: { kind: "blank" } },
    { row: 0, column: 1, formula: "=A1+1", value: { kind: "blank" } },
    { row: 0, column: 2, formula: "=EXP(0)", value: { kind: "blank" } }
  ] }] }, context, true);
  const saved = read(await createXlsxWriter("2008")(book, [], context), { xlfn: true }).Sheets.Dates!;
  expect(saved.A1).toMatchObject({ f: 'DATE("2024",2,29)', t: "n", v: 45351 });
  expect(saved.B1).toMatchObject({ f: "A1+1", t: "n", v: 45352 });
  expect(saved.C1).toMatchObject({ f: "_xlfngnumeric.EXP(0)", t: "n", v: 1 });
});
