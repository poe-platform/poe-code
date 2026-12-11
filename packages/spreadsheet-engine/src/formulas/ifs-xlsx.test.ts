import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves numeric and blank IFS results, text errors and lazy controls without changing XLSX formulas or inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/ifs-coercion.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(7);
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
  expect(after.A3).toBeUndefined();
  for (const [address, type, value] of [
    ["B1", "n", 3], ["B2", "e", 42], // #N/A
    ["B3", "n", 4], ["B4", "n", 3],
    ["B5", "e", 15], ["B6", "n", 3], // #VALUE! and lazy TRUE control
    ["A5", "e", 7] // Input formula 1/0 remains live.
  ] as const) expect(after[address]).toMatchObject({ t: type, v: value });

  const saved = await readXlsx(output, context);
  for (const cell of saved.sheets[0]!.cells.filter(cell => cell.formula)) {
    expect(cell.cachedResult).toEqual(cell.value);
    expect(cell.formulaDirty).toBe(false);
  }
});
