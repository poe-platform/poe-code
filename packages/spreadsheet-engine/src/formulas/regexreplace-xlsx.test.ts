import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("preserves Unicode replacements, live formulas and typed XLSX caches", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const inputs = ["café42", "東京42", "😀42東京", "abc42"];
  const book = { sheets: [{ id: "s", name: "S", cells: inputs.flatMap((value, row) => [
    { row, column: 0, value: { kind: "string" as const, value } },
    { row, column: 1, formula: `=REGEXREPLACE(A${row + 1},"[0-9]+","X")`, value: { kind: "blank" as const } },
    { row, column: 2, formula: `=REGEXREPLACE(A${row + 1},"[0-9]+","😀")`, value: { kind: "blank" as const } }
  ]) }] };
  const first = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(first, [], context);
  const saved = read(bytes).Sheets.S!;
  for (const [row, prefix] of ["café", "東京", "😀", "abc"].entries()) {
    const suffix = row === 2 ? "東京" : "";
    expect(saved[`A${row + 1}`]).toMatchObject({ t: "s", v: inputs[row] });
    expect(saved[`B${row + 1}`]).toMatchObject({ t: "s", v: prefix + "X" + suffix, f: expect.stringContaining("REGEXREPLACE(") });
    expect(saved[`C${row + 1}`]).toMatchObject({ t: "s", v: prefix + "😀" + suffix, f: expect.stringContaining("REGEXREPLACE(") });
  }
  const imported = await readXlsx(bytes, context);
  const second = recalculateWorkbook(imported, context, true);
  for (const cell of first.sheets[0]!.cells) {
    expect(second.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column))
      .toMatchObject({ value: cell.value });
  }
  const edited = { ...imported, sheets: imported.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 0 && cell.column === 0 ? { ...cell, value: { kind: "string" as const, value: "é7😀" } } : cell
  ) })) };
  const changed = read(await createXlsxWriter("2008")(recalculateWorkbook(edited, context, true), [], context)).Sheets.S!;
  expect(changed.B1).toMatchObject({ t: "s", v: "éX😀", f: saved.B1!.f });
  expect(changed.C1).toMatchObject({ t: "s", v: "é😀😀", f: saved.C1!.f });
});
