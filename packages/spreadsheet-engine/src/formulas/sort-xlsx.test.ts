import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// The reduced fixture projects the saved Excel caches in ironcalc-sort.xlsx;
// see fixtures/ironcalc-sort-NOTICE.md. No live Excel invocation is required.
it("sorts blank keys last in either direction and writes numeric zeroes in row and column spills", async () => {
  const input = await readFile(new URL("./fixtures/sort-blanks.xlsx", import.meta.url));
  const book = recalculateWorkbook(await readXlsx(input, context), context, true);
  const bytes = await createXlsxWriter("2008")(book, [], context);
  const before = read(input).Sheets.Blanks!, after = read(bytes).Sheets.Blanks!;
  const expected: Record<string, readonly (number | string)[]> = {
    D: [-1, 0, 2, "x", 0], E: ["minus", "zero", "two", "text", "blank"],
    G: ["x", 2, 0, -1, 0], H: ["text", "two", "zero", "minus", "blank"]
  };
  for (const [column, values] of Object.entries(expected)) for (const [row, value] of values.entries()) {
    const address = `${column}${row + 1}`;
    expect.soft(after[address], address).toMatchObject({ t: typeof value === "number" ? "n" : "s", v: value,
      F: column === "D" || column === "E" ? "D1:E5" : "G1:H5" });
  }
  for (const [row, values] of [[10, [-1, 0, 2, "x", 0]], [12, ["x", 2, 0, -1, 0]], [14, [-1, 0, 2, "x"]]] as const) {
    for (const [column, value] of values.entries()) {
      const address = `${"ABCDE"[column]}${row}`;
      expect.soft(after[address], address).toMatchObject({ t: typeof value === "number" ? "n" : "s", v: value,
        F: `A${row}:${row === 14 ? "D" : "E"}${row}` });
    }
  }
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!")) continue;
    if (cell.f) expect(after[address]!.f, address).toBe(cell.f);
    else if (cell.v !== undefined) expect(after[address], address).toMatchObject({ t: cell.t, v: cell.v });
  }
  expect(after.A2?.v).toBeUndefined();
});

it("matches all original Excel SORT/SORTBY sheet caches, formula text, and spill positions", async () => {
  const input = await readFile(new URL("./fixtures/ironcalc-sort.xlsx", import.meta.url));
  const book = recalculateWorkbook(await readXlsx(input, context), context, true);
  const bytes = await createXlsxWriter("2008")(book, [], context);
  const before = read(input).Sheets.Sheet1!, after = read(bytes).Sheets.Sheet1!;
  let checked = 0;
  for (const [address, cell] of Object.entries(before)) {
    if (address.startsWith("!") || cell.v === undefined) continue;
    expect.soft(after[address], address).toMatchObject({ t: cell.t, v: cell.v });
    if (cell.f?.includes("SORT")) expect.soft(after[address]?.f, address).toBe(cell.f);
    if (cell.F) expect.soft(after[address]?.F, address).toBe(cell.F);
    if (cell.f || cell.F) checked++;
  }
  expect(checked).toBe(212);
});
