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

// Excel reference: IronCalc xlsx/tests/calc_tests/ENGINEERING/ERFs.xlsx
// at 4b72c356200583572b2de0327710f81515b5604c.
it.each([
  { fixture: "erf-calibration.xlsx", sheet: "Report", column: 1, rows: [0, 1, 2, 3], values: [-0.5204998778130465, -5205, -5205, 5205] },
  { fixture: "erf-blank-reference.xlsx", sheet: "Sheet1", column: 2, rows: [19], values: [-1] }
])("preserves ERF blank endpoint results when recalculating $fixture", async ({ fixture, sheet, column, rows, values }) => {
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
    for (const bytes of [input, await readFuseFile(fs, "/result.xlsx")]) {
      const book = await readXlsx(bytes, context);
      const report = book.sheets.find(candidate => candidate.name === sheet)!;
      for (const [index, row] of rows.entries()) {
        const value = { kind: "number", value: expect.closeTo(values[index]!, 10) };
        expect(report.cells.find(cell => cell.row === row && cell.column === column)).toMatchObject({
          value, cachedResult: value
        });
      }
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
