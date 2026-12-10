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

// The report compares 1-T.DIST(3.7,2.9,TRUE) with a 3% threshold and an
// explicit INT(2.9) control. Excel truncates the degrees of freedom to 2.
it("keeps the XLSX probability above 3% and the decision HOLD after recalculation", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL("./fixtures/fractional-t-distribution.xlsx", import.meta.url))));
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
    const workbook = await readXlsx(await readFuseFile(fs, "/result.xlsx"), context);
    const report = workbook.sheets.find(sheet => sheet.name === "Report")!;
    for (const row of [0, 2]) {
      const cell = report.cells.find(cell => cell.row === row && cell.column === 1)!;
      expect(cell.value.kind).toBe("number");
      if (cell.value.kind === "number") expect(cell.value.value).toBeCloseTo(0.0329533550971833, 13);
      expect(cell.cachedResult).toEqual(cell.value);
    }
    expect(report.cells.find(cell => cell.row === 1 && cell.column === 1)?.value)
      .toEqual({ kind: "string", value: "HOLD" });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
