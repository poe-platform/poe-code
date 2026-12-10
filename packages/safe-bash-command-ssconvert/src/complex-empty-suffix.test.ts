import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

// Excel reference: IronCalc/IronCalc at 4b72c356, xlsx/tests/calc_tests/ENGINEERING/COMPLEXs.xlsx.
it.each([
  { fixture: "complex-empty-suffix-signal", sheet: "Report", cells: [[0, 1, "3+4i"], [1, 1, 5], [2, 1, 5]] },
  { fixture: "complex-empty-suffix-excel", sheet: "Sheet1", cells: [[9, 3, "1+2i"], [9, 4, 2], [9, 5, 1], [9, 6, 2.23606797749979]] }
])("preserves complex readings with an empty suffix when recalculating $fixture", async ({ fixture, sheet, cells }) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 }
  };
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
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
    for (const bytes of [input, await readFuseFile(fs, "/saved.xlsx")]) {
      const book = await readXlsx(bytes, context);
      const report = book.sheets.find(candidate => candidate.name === sheet)!;
      for (const [row, column, expected] of cells) {
        const value = { kind: typeof expected === "string" ? "string" : "number", value: expected };
        expect(report.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({
          formula: expect.any(String), value, cachedResult: value
        });
      }
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
