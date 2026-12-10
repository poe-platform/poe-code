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
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

// Minimized Excel workbook from:
// https://github.com/IronCalc/IronCalc/blob/4b72c356200583572b2de0327710f81515b5604c/xlsx/tests/calc_tests/LOOKUP_AND_REFERENCE/XMATCH_arrays.xlsx
// Excel caches B12 as 4: the greatest price break <= 25 is 20, not 30.
it("recalculates descending XMATCH in an XLSX workbook", async () => {
  const input = new Uint8Array(await readFile(new URL("./fixtures/xmatch-descending.xlsx", import.meta.url)));
  const fs = createMemoryFuseFileSystem();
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
    const cell = output.sheets[0]!.cells.find(cell => cell.row === 11 && cell.column === 1)!;
    expect(cell.value).toEqual({ kind: "number", value: 4 });
    expect(cell.cachedResult).toEqual({ kind: "number", value: 4 });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
