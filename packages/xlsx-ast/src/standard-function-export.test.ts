import { read } from "@e965/xlsx";
import { defaultSsconvertLimits } from "@poe-code/spreadsheet-engine";
import type { Workbook } from "@poe-code/spreadsheet-ast";
import { expect, it } from "vitest";
import { createXlsxWriter } from "./xlsx.js";

it("exports native standard functions using the installed engine while retaining private identities", async () => {
  const formulas = [
    ["IF(A1,A2,A3)", "IF(A1,A2,A3)"],
    ["INDEX(A1:A3,2)", "INDEX(A1:A3,2)"],
    ["OFFSET(A1,1,0)", "OFFSET(A1,1,0)"],
    ["BITAND(3,1)", "_xlfngnumeric.BITAND(3,1)"],
    ["G_DURATION(0.1,100,200)", "_xlfngnumeric.G_DURATION(0.1,100,200)"]
  ];
  const workbook: Workbook = { sheets: [{ id: "s", name: "Summary", cells: formulas.map(([formula], row) => ({
    row, column: 1, formula: "=" + formula, value: { kind: "blank" }
  })) }] };
  const bytes = await createXlsxWriter("2008")(workbook, [], {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  });
  const sheet = read(bytes, { xlfn: true }).Sheets.Summary!;
  expect(formulas.map((_, row) => sheet[`B${row + 1}`]?.f)).toEqual(formulas.map(([, exported]) => exported));
});
