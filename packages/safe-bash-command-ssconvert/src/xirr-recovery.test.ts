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

// Excel reference: IronCalc xlsx/tests/calc_tests/FINANCIAL/XIRR.xlsx
// at 4b72c356200583572b2de0327710f81515b5604c, Sheet1!R13.
it.each(["xirr-recovery", "xirr-excel-reference"])("preserves negative XIRR and loss escalation in %s.xlsx", async fixture => {
  const fs = createMemoryFuseFileSystem();
  const input = new Uint8Array(await readFile(new URL(`./fixtures/${fixture}.xlsx`, import.meta.url)));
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
    const original = await readXlsx(input, context);
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    for (const sheet of original.sheets) {
      const saved = output.sheets.find(candidate => candidate.name === sheet.name)!;
      for (const cell of sheet.cells.filter(candidate => candidate.formula)) {
        const value = cell.value.kind === "number"
          ? { kind: "number", value: expect.closeTo(cell.value.value, 10) } : cell.value;
        expect(saved.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column))
          .toMatchObject({ formula: cell.formula, value, cachedResult: value });
      }
    }
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
