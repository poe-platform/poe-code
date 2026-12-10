import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

// Excel reference: IronCalc/IronCalc at 4b72c356, xlsx/tests/calc_tests/INFORMATION/N.xlsx.
it.each([
  { fixture: "n-text-memo.xlsx", sheet: "Report", row: 2, column: 1, expected: 4250 },
  { fixture: "n-excel-reference.xlsx", sheet: "N", row: 11, column: 1, expected: 0 }
])("preserves N text-reference results when recalculating $fixture", async ({ fixture, sheet, row, column, expected }) => {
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
    const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const report = book.sheets.find(candidate => candidate.name === sheet)!;
    expect(report.cells.find(cell => cell.row === row && cell.column === column)?.value)
      .toEqual({ kind: "number", value: expected });
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});

it.each([
  ["text-memo.xlsx", "Report", 2, 4250],
  ["n-text-excel-reference.xlsx", "N", 11, 0]
] as const)("preserves the saved N result after recalculating %s", async (filename, sheetName, row, expected) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 1000000 }
  };
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${filename}`, import.meta.url))));
  const original = await readXlsx(await readFuseFile(fs, "/input.xlsx"), context);
  expect(original.sheets.find(sheet => sheet.name === sheetName)!.cells.find(cell => cell.row === row && cell.column === 1)?.value)
    .toEqual({ kind: "number", value: expected });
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
    const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const sheet = book.sheets.find(sheet => sheet.name === sheetName)!;
    expect(sheet.cells.find(cell => cell.row === row && cell.column === 1)?.value)
      .toEqual({ kind: "number", value: expected });
    if (sheetName === "Report") {
      expect(sheet.cells.find(cell => cell.row === 1 && cell.column === 1))
        .toMatchObject({ formula: "=N(Invoices!B2)", value: { kind: "number", value: 0 } });
      expect(sheet.cells.find(cell => cell.row === 3 && cell.column === 1)?.value)
        .toEqual({ kind: "boolean", value: true });
      expect(book.sheets.find(sheet => sheet.name === "Invoices")!.cells.find(cell => cell.row === 1 && cell.column === 1)?.value)
        .toEqual({ kind: "string", value: "60240" });
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
