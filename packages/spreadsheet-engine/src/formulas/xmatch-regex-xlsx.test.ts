import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates Excel regex lookups and their dependents while preserving formulas and input types", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/xmatch-regex.xlsx", import.meta.url));
  const original = read(input).Sheets.Sheet1!;
  const book = await readXlsx(input, context);
  const first = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = read(first).Sheets.Sheet1!;
  for (const [address, cell] of Object.entries(original)) {
    if (address.startsWith("!")) continue;
    expect(saved[address]).toMatchObject({ t: cell.t, v: cell.v });
    if (cell.f) expect(saved[address]!.f).toBe(cell.f);
  }
  expect(saved.D6).toMatchObject({ t: "n", v: 4 });
  expect(saved.D7).toMatchObject({ t: "n", v: 8 });
  expect(saved.E6).toMatchObject({ t: "s", v: "Germany" });
  expect(saved.E7).toMatchObject({ t: "s", v: "Francialy" });

  const edited = await readXlsx(first, context);
  const changed = { ...edited, sheets: edited.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 4 && cell.column === 0 ? { ...cell, value: { kind: "string" as const, value: "Greece" } } : cell
  ) })) };
  const second = await createXlsxWriter("2008")(recalculateWorkbook(changed, context, true), [], context);
  const updated = read(second).Sheets.Sheet1!;
  expect(updated.A5).toMatchObject({ t: "s", v: "Greece" });
  expect(updated.D6).toMatchObject({ t: "n", v: 7 });
  expect(updated.E6).toMatchObject({ t: "s", v: "Italy" });
  expect(updated.D7).toMatchObject({ t: "n", v: 8 });
  expect(updated.E7).toMatchObject({ t: "s", v: "Francialy" });
  for (const [address, cell] of Object.entries(saved)) {
    if (cell.f) expect(updated[address]!.f).toBe(cell.f);
    else if (!address.startsWith("!") && address !== "A5") expect(updated[address]).toMatchObject({ t: cell.t, v: cell.v });
  }
});
