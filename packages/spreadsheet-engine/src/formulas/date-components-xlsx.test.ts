import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates uncached Excel special dates, saves formulas and numeric inputs, and updates dependents", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/date-components.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const withDependents = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: [
    ...sheet.cells,
    ...[1, 2, 3].map(row => ({ row, column: 4,
      formula: `=SUM(B${row + 1}:D${row + 1})`, value: { kind: "blank" as const } }))
  ] })) };
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(withDependents, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  const expected = [[0, 1, 1900, 1901], [29, 2, 1900, 1931], [1, 3, 1900, 1904]];
  for (const [index, values] of expected.entries()) {
    const row = index + 2;
    expect(after[`A${row}`]).toMatchObject({ t: before[`A${row}`]!.t, v: before[`A${row}`]!.v });
    for (const [column, name] of ["B", "C", "D", "E"].entries()) {
      const address = `${name}${row}`;
      expect(after[address]).toMatchObject({
        t: "n", v: values[column],
        f: name === "E" ? `SUM(B${row}:D${row})` : before[address]!.f
      });
    }
  }
});
