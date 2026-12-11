import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

it("preserves Excel DATEDIF literal and reference results through XLSX recalculation", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 1000, sheets: 10, operations: 10000, workbookWork: 1000000 }
  };
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL("./fixtures/datedif-reference.xlsx", import.meta.url)));
  await writeFuseFile(fs, "/input.xlsx", input);
  const original = await readXlsx(input, context);
  const cells = original.sheets.find(sheet => sheet.name === "YEARFRAC_DATEDIF")!.cells;
  // D2 uses the literal "D"; K2, K5:K7 use unit cells; K9 propagates a unit error.
  const expected = [[1, 3, 9], [1, 10, 365], [4, 10, 30], [5, 10, 11], [6, 10, 365], [8, 10, "#DIV/0!"]] as const;
  for (const [row, column, value] of expected) {
    expect(cells.find(cell => cell.row === row && cell.column === column)!.value)
      .toEqual({ kind: typeof value === "number" ? "number" : "error", value });
  }
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs,
      ...createCommandArguments(["--recalc", "input.xlsx", "result.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    const recalculated = output.sheets.find(sheet => sheet.name === "YEARFRAC_DATEDIF")!;
    for (const [row, column] of expected) {
      const cell = cells.find(cell => cell.row === row && cell.column === column)!;
      expect(recalculated.cells.find(candidate => candidate.row === row && candidate.column === column))
        .toMatchObject({ formula: cell.formula, value: cell.value, cachedResult: cell.value });
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
