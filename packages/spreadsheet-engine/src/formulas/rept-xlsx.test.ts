import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves REPT length errors and IFERROR caches while preserving XLSX formulas and inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/rept-length.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(8);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const name = book.sheets[0]!.name;
  const before = read(input, { sheetStubs: true }).Sheets[name]!;
  const after = read(bytes).Sheets[name]!;
  for (const [address, t, v] of [
    ["B1", "n", 32767], ["B2", "e", 15], ["B3", "s", "too long"],
    ["B4", "e", 15], ["B5", "n", 32766], ["B6", "n", 0],
    ["B7", "n", 20000], ["A5", "e", 7]
  ] as const) {
    expect(after[address]).toMatchObject({ f: before[address]!.f, t, v });
  }
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.f) continue;
    expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});
