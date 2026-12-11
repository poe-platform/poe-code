import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("retains REGEXTEST formulas, logical caches and input strings through XLSX save and reimport", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/regextest.xlsx", import.meta.url));
  const original = read(input).Sheets.REGEXTEST!;
  const imported = await readXlsx(input, context);
  const book = { ...imported, sheets: imported.sheets.filter(sheet => sheet.name === "REGEXTEST") };
  const first = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(first, [], context);
  const saved = read(bytes).Sheets.REGEXTEST!;
  for (const address of ["A1", "A2", "A3", "A4"]) {
    expect(saved[address]).toMatchObject({ t: original[address]!.t, v: original[address]!.v });
  }
  for (const address of ["A2", "A3", "A4"]) {
    expect(saved[address]!.f).toContain("REGEXTEST(");
  }
  const reimported = await readXlsx(bytes, context);
  const rechecked = recalculateWorkbook(reimported, context, true);
  for (const cell of first.sheets[0]!.cells) {
    expect(rechecked.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ value: cell.value, ...(cell.formula ? { formula: cell.formula } : {}) });
  }
  const changed = { ...reimported, sheets: reimported.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "string" as const, value: "123" } } : cell
  ) })) };
  const second = read(await createXlsxWriter("2008")(recalculateWorkbook(changed, context, true), [], context)).Sheets.REGEXTEST!;
  expect(second.A1).toMatchObject({ t: "s", v: "123" });
  for (const [address, value] of [["A2", false], ["A3", false], ["A4", true]] as const) {
    expect(second[address]).toMatchObject({ t: "b", v: value, f: saved[address]!.f });
  }
});
