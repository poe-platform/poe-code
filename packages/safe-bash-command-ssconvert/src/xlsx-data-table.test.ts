import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 1000000, workbookTextBytes: 10000000 }
};

it.each([false, true])("keeps a saved forecast responsive to scenario inputs (recalc=%s)", async recalc => {
  const fs = new MemoryFileSystem();
  await fs.writeFile("/forecast.xlsx", new Uint8Array(await readFile(new URL("../../xlsx-ast/src/fixtures/what-if-forecast.xlsx", import.meta.url))));
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs.fuse!,
      ...createCommandArguments([...(recalc ? ["--recalc"] : []), "forecast.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    expect(errors.join("")).not.toContain("Invalid expression");
    let book = await readXlsx(await fs.readFile("/saved.xlsx"), context);
    expect(book.sheets[0]!.formulaGroups).toContainEqual(expect.objectContaining({
      kind: "array", expression: "=TABLE(,A1)",
      range: { startRow: 3, startColumn: 2, endRow: 4, endColumn: 2 }
    }));
    book = { ...book, sheets: book.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
      cell.row === 3 && cell.column === 1 ? { ...cell, value: { kind: "number" as const, value: 7 } } : cell) })) };
    book = recalculateWorkbook(book, context, true);
    const value = (row: number, column: number) => book.sheets[0]!.cells.find(c => c.row === row && c.column === column)?.value;
    expect(value(3, 2)).toEqual({ kind: "number", value: 70 });
    expect(value(4, 2)).toEqual({ kind: "number", value: 20 });
    expect(value(0, 0)).toEqual({ kind: "number", value: 0.5 });
    expect(value(2, 2)).toEqual({ kind: "number", value: 5 });
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
