import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 },
  own() {}
};

// The reference workbook retains Excel-calculated TBILLEQ rows from
// IronCalc/IronCalc at 4b72c356200583572b2de0327710f81515b5604c,
// xlsx/tests/calc_tests/FINANCIAL/TBILLs.xlsx.
it.each([
  { fixture: "tbill-leap.xlsx", sheet: "Report", column: 1, expected: [
    { row: 0, value: { kind: "number", value: expect.closeTo(93.9, 12) } },
    { row: 1, value: { kind: "number", value: expect.closeTo(939000, 8) } },
    { row: 2, value: { kind: "number", value: expect.closeTo(93.9, 12) } },
    { row: 3, value: { kind: "number", value: expect.closeTo(93.91666666666667, 12) } }
  ] },
  { fixture: "tbill-leap-excel-reference.xlsx", sheet: "Sheet1", column: 3, expected: [
    { row: 4, value: { kind: "number", value: expect.closeTo(0.8482759796652481, 12) } },
    { row: 5, value: { kind: "number", value: expect.closeTo(0.8522961312491701, 12) } },
    { row: 6, value: { kind: "number", value: expect.closeTo(0.8482759796652481, 12) } },
    { row: 7, value: { kind: "error", value: "#NUM!" } }
  ] },
  { fixture: "tbilleq-bill.xlsx", sheet: "Report", column: 1, expected: [
    { row: 0, value: { kind: "number", value: expect.closeTo(0.08640442726216278, 12) } },
    { row: 1, value: { kind: "string", value: "PASS" } },
    { row: 2, value: { kind: "number", value: expect.closeTo(0.08640442726216278, 12) } }
  ] },
  { fixture: "tbilleq-excel-reference.xlsx", sheet: "Sheet1", column: 3, expected: [
    { row: 1, value: { kind: "number", value: expect.closeTo(0.67843866171003719, 12) } },
    { row: 3, value: { kind: "number", value: expect.closeTo(2.5066048253748145, 12) } }
  ] }
])("preserves Treasury values and dependent decisions in $fixture after recalculation", async ({ fixture, sheet, column, expected }) => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    const report = output.sheets.find(candidate => candidate.name === sheet)!;
    for (const { row, value } of expected) {
      expect(report.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({
        value, cachedResult: value
      });
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
