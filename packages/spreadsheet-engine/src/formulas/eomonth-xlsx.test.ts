import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves EOMONTH boolean errors and numeric controls without changing inputs or formulas", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/eomonth-input-types.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (let row = 2; row <= 6; row++) {
    expect(after[`C${row}`]!.f).toBe(before[`C${row}`]!.f);
    for (const column of ["A", "B"]) {
      expect(after[`${column}${row}`]!.t).toBe(before[`${column}${row}`]!.t);
      expect(after[`${column}${row}`]!.v).toBe(before[`${column}${row}`]!.v);
    }
  }
  // Excel caches in IronCalc's DATE_AND_TIME/EOMONTH.xlsx, C11/C12/C50,
  // establish that boolean month and date references produce #VALUE!.
  for (let row = 2; row <= 4; row++) {
    expect(after[`C${row}`]).toMatchObject({ t: "e", v: 15 });
  }
  expect(after.C5).toMatchObject({ t: "n", v: 45046 });
  expect(after.C6).toMatchObject({ t: "n", v: 45016 });
});
