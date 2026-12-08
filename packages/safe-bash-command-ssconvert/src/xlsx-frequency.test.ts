import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

// Excel reference: IronCalc/IronCalc at 4b72c356, xlsx/tests/calc_tests/STATISTICAL/FREQUENCY.xlsx.
it.each([
  { fixture: "frequency-counts.xlsx", sheet: "Report", row: 0, column: 1, counts: [5, 1, 2, 3] },
  { fixture: "frequency-excel.xlsx", sheet: "Sheet1", row: 16, column: 3, counts: [5, 1, 2, 3, 4] }
])("preserves FREQUENCY threshold order when recalculating $fixture", async ({ fixture, sheet, row, column, counts }) => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 1000000 }
  };
  const fs = new MemoryFileSystem();
  await fs.writeFile("/counts.xlsx", new Uint8Array(await readFile(new URL(`./fixtures/${fixture}`, import.meta.url))));
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs.fuse!,
      ...createCommandArguments(["--recalc", "counts.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await fs.readFile("/saved.xlsx"), context);
    const report = book.sheets.find(candidate => candidate.name === sheet)!;
    for (const [offset, count] of counts.entries()) {
      expect(report.cells.find(cell => cell.row === row + offset && cell.column === column)?.value)
        .toEqual({ kind: "number", value: count });
    }
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
