import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { defaultSsconvertLimits } from "./engine.js";
import { createXlsxWriter, readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

it.each([
  [0, [2, 4250, 2]],
  [-1, [1, 0, 1]],
  [7, [3, 0, 3]]
] as const)("recalculates the payroll XLSX at day offset %s", async (offset, expected) => {
  const workbookContext = { ...context, limits: defaultSsconvertLimits };
  let input: Uint8Array = new Uint8Array(await readFile(new URL("./fixtures/payroll.xlsx", import.meta.url)));
  if (offset !== 0) {
    const book = await readXlsx(input, workbookContext);
    const date = book.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 0)!;
    if (date.value.kind !== "number") throw new Error("Expected settlement date serial");
    const serial = date.value.value + offset;
    input = await createXlsxWriter("2008")({ ...book, sheets: book.sheets.map(sheet => ({
      id: sheet.id, name: sheet.name, cells: sheet.cells.map(cell => cell === date
        ? { ...cell, value: { kind: "number", value: serial } } : cell)
    })) }, [], workbookContext);
  }
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/payroll.xlsx", input);
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments(["--recalc", "payroll.xlsx", "result.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), workbookContext);
    const report = output.sheets.find(sheet => sheet.name === "Report")!;
    expect([0, 1, 2].map(row => report.cells.find(cell => cell.row === row && cell.column === 1)!.value))
      .toEqual(expected.map(value => ({ kind: "number", value })));
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
