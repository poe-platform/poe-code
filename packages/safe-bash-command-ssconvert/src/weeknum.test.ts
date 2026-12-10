import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { defaultSsconvertLimits } from "./engine.js";
import { createXlsxWriter, readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { recalculateWorkbook } from "./formulas/evaluator.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};

function calculate(formula: string, dateSystem: "1900" | "1904" = "1900") {
  return recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "S", cells: [{
    row: 0, column: 0, formula, formulaDirty: true, value: { kind: "blank" }
  }] }] }, context).sheets[0]!.cells[0]!.value;
}

// January 1, 2025 is Wednesday; these are the first starts of week 2.
it.each([[11, 6], [12, 7], [13, 8], [14, 2], [15, 3], [16, 4], [17, 5]])(
  "starts WEEKNUM return type %s at January %s", (method, day) => {
    for (const dateSystem of ["1900", "1904"] as const) {
      expect(calculate(`=WEEKNUM(DATE(2025,1,1),${method})`, dateSystem)).toEqual({ kind: "number", value: 1 });
      expect(calculate(`=WEEKNUM(DATE(2025,1,${day - 1}),${method})`, dateSystem)).toEqual({ kind: "number", value: 1 });
      expect(calculate(`=WEEKNUM(DATE(2025,1,${day}),${method})`, dateSystem)).toEqual({ kind: "number", value: 2 });
    }
  }
);

it.each([
  ["=WEEKNUM(DATE(2025,1,5))", 2],
  ["=WEEKNUM(DATE(2025,1,5),1)", 2],
  ["=WEEKNUM(DATE(2025,1,5),2)", 1],
  ["=WEEKNUM(DATE(2025,1,6),2)", 2],
  ["=WEEKNUM(DATE(2021,1,1),11)", 1],
  ["=WEEKNUM(DATE(2021,1,1),21)", 53],
  ["=WEEKNUM(DATE(2021,1,1),150)", 53],
  ["=WEEKNUM(DATE(2018,12,31),11)", 53],
  ["=WEEKNUM(DATE(2018,12,31),21)", 1],
  ["=WEEKNUM(DATE(2018,12,31),150)", 1]
] as const)("preserves calendar and ISO week rules for %s", (formula, value) => {
  expect(calculate(formula)).toEqual({ kind: "number", value });
});

it.each([0, 3, 10, 18, 20, 22, 149, 151])("rejects unsupported WEEKNUM return type %s", method => {
  expect(calculate(`=WEEKNUM(DATE(2025,1,1),${method})`)).toEqual({ kind: "error", value: "#VALUE!" });
});
it("preserves invalid serial validation for WEEKNUM", () => {
  expect(calculate("=WEEKNUM(60,11)")).toEqual({ kind: "error", value: "#VALUE!" });
});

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
