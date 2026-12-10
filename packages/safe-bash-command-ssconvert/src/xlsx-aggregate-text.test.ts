import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

// Reduced Excel references: IronCalc/IronCalc at 4b72c356,
// xlsx/tests/calc_tests/STATISTICAL/{MINA_MAXA,AVERAGE}.xlsx.
it.each([
  { fixture: "aggregate-minimum.xlsx", sheet: "Report", column: 1, rows: [0, 1, 2], expected: [-10, "REVIEW", -10] },
  { fixture: "aggregate-average.xlsx", sheet: "Report", column: 1, rows: [0, 1, 2], expected: [50, 250, 50] },
  { fixture: "aggregate-excel-mina-maxa.xlsx", sheet: "Sheet1", column: 10, rows: [0], expected: [-1] },
  { fixture: "aggregate-excel-average.xlsx", sheet: "Sheet1", column: 12, rows: [14, 15], expected: [42, 42] }
])("preserves scalar numeric text when recalculating $fixture", async ({ fixture, sheet, column, rows, expected }) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 1000000 }
  };
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url))));
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    for (const path of ["/input.xlsx", "/saved.xlsx"]) {
      const book = await readXlsx(await readFuseFile(fs, path), context);
      const report = book.sheets.find(candidate => candidate.name === sheet)!;
      expect(rows.map(row => report.cells.find(cell => cell.row === row && cell.column === column)?.value))
        .toEqual(expected.map(value => ({ kind: typeof value === "number" ? "number" : "string", value })));
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
