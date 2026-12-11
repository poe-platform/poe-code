import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves parity boolean errors and numeric controls while preserving XLSX inputs and formulas", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/parity-booleans.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(14);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const sheet = book.sheets[0]!.name;
  const before = read(input, { sheetStubs: true }).Sheets[sheet]!;
  const after = read(output).Sheets[sheet]!;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  for (const address of ["B1", "C1", "B2", "C2", "E1", "F1"]) {
    expect(after[address]).toMatchObject({ t: "e", v: 15 }); // #VALUE!
  }
  for (const [row, odd] of [[3, true], [4, false], [5, true], [6, false]] as const) {
    expect(after[`B${row}`]).toMatchObject({ t: "b", v: odd });
    expect(after[`C${row}`]).toMatchObject({ t: "b", v: !odd });
  }
});
