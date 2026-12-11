import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("preserves TIMEVALUE formulas and saves Excel-compatible caches in XLSX", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/timevalue-input-types.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets.Checks!;
  const after = read(bytes).Sheets.Checks!;
  for (let row = 2; row <= 9; row++) {
    expect(after[`B${row}`]!.f).toBe(before[`B${row}`]!.f);
    if (!before[`A${row}`]?.f) {
      expect(after[`A${row}`]?.t).toBe(before[`A${row}`]?.t);
      expect(after[`A${row}`]?.v).toBe(before[`A${row}`]?.v);
    }
  }
  for (let row = 2; row <= 6; row++) {
    expect(after[`B${row}`]).toMatchObject({ t: "e", v: 15 }); // #VALUE!
  }
  expect(after.B7).toMatchObject({ t: "n", v: 0.5 });
  expect(after.B8).toMatchObject({ t: "n", v: 199 / 288 });
  expect(after.B9).toMatchObject({ t: "e", v: 7 }); // #DIV/0!
});
