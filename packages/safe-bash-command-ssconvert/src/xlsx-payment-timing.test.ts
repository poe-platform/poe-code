import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

it("keeps invalid payment timing allocations in review after XLSX recalculation", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {},
    environment: { env: {}, locale: "C", timezone: "UTC" },
    limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 1000000 }
  };
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/timing.xlsx", new Uint8Array(await readFile(new URL("./fixtures/payment-timing.xlsx", import.meta.url))));
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const errors: string[] = [];
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "timing.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const report = book.sheets.find(sheet => sheet.name === "Report")!;
    expect(report.cells.find(cell => cell.row === 2 && cell.column === 1)?.value)
      .toEqual({ kind: "string", value: "REVIEW" });
    for (const row of [0, 1]) {
      const cell = report.cells.find(cell => cell.row === row && cell.column === 1)!;
      expect(cell.value).toEqual({ kind: "error", value: "#NUM!" });
      expect(cell.formula).toBeDefined();
    }
    expect(report.cells.find(cell => cell.row === 3 && cell.column === 1)?.value)
      .toEqual({ kind: "number", value: expect.closeTo(-28670.365748909193, 8) });
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
