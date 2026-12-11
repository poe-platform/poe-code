import { readFile } from "node:fs/promises";
import { read, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Reduced from IronCalc's Apache-2.0 TEXTBEFORE_TEXTAFTER.xlsx reference:
// cbb40012a4e3a69a989058ce0e24e17438668522, G2/I2 and G5/I5.
it.each([
  ["text-fallback.xlsx", [["s", "b"], ["s", "a"], ["s", "missing"], ["s", "missing"], ["n", 7], ["s", "b"]]],
  ["text-error-fallback.xlsx", [["s", "b"], ["s", "a"], ["e", 7], ["e", 7], ["s", "b"]]]
] as const)("recalculates %s with typed caches, live formulas and unchanged constants", async (fixture, expected) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL(`./fixtures/${fixture}`, import.meta.url));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(expected.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const output = await createXlsxWriter("2008")(calculated, [], context);
  expect(book).toEqual(original);
  const before = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  const saved = read(output), after = saved.Sheets[book.sheets[0]!.name]!;
  for (const [row, [t, v]] of expected.entries()) expect(after[`B${row + 1}`]).toMatchObject({ t, v });
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f).toBe(cell.f);
    else expect(after[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
  const restored = await readXlsx(output, context);
  for (const cell of calculated.sheets[0]!.cells) {
    expect(restored.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ value: cell.value, ...(cell.formula ? { formula: cell.formula, cachedResult: cell.value, formulaDirty: false } : {}) });
  }

  // Remove every saved formula cache and prove reimport calculates the same results.
  for (const cell of Object.values(after)) if (typeof cell === "object" && cell.f) {
    delete cell.v;
    delete cell.w;
  }
  const uncached = await readXlsx(new Uint8Array(write(saved, { type: "buffer", bookType: "xlsx", ignoreEC: false })), context);
  for (const cell of uncached.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const recalculated = recalculateWorkbook(uncached, context, true);
  for (const cell of calculated.sheets[0]!.cells) {
    expect(recalculated.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ value: cell.value, ...(cell.formula ? { formula: cell.formula } : {}) });
  }
});
