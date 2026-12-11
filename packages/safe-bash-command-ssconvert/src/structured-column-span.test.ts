import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { setCellText } from "@poe-code/spreadsheet-engine/workbook/updates/index";
import { recalculateWorkbook } from "@poe-code/spreadsheet-engine/formulas/evaluator";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { readXlsx, createXlsxWriter } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import type { CapabilityContext } from "./contracts.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 10000 },
  own() {}
};

it.each([false, true])("keeps live table column spans through repeated XLSX conversion (recalc=%s)", async recalc => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL("./fixtures/structured-column-span.xlsx", import.meta.url))));
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  const command = createSsconvertCommand({ formats: [xlsxFormat] });
  const convert = async (args: string[]) => {
    const result = await command.execute({
      command: "ssconvert", cwd: "/", env: {}, fs, ...createCommandArguments(args),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
  };
  try {
    await convert([...(recalc ? ["--recalc"] : []), "input.xlsx", "saved.xlsx"]);
    let book = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const table = book.sheets[0]!.unsupportedRecords?.find(record => record.kind === "table");
    expect(table?.data).toMatchObject({ attributes: { name: "Table1", ref: "A1:B3" } });
    expect(book.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 2)).toMatchObject({
      formula: "=SUM(Table1[[A]:[B]])", value: { kind: "number", value: 10 }
    });
    // Edit both endpoints, with a save and second command conversion between edits.
    for (const [column, value, expected] of [[0, "11", 20], [1, "13", 30]] as const) {
      const edited = setCellText(book, { sheet: book.sheets[0]!.id, startRow: 1, endRow: 1, startColumn: column, endColumn: column }, value, context);
      expect(edited.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 2)?.formulaDirty).toBe(true);
      const calculated = recalculateWorkbook(edited, context);
      expect(calculated.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 2)?.value).toEqual({ kind: "number", value: expected });
      await writeFuseFile(fs, "/edited.xlsx", await createXlsxWriter("2008")(calculated, [], context));
      await convert(["--recalc", "edited.xlsx", "reopened.xlsx"]);
      book = await readXlsx(await readFuseFile(fs, "/reopened.xlsx"), context);
      expect(book.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 2)).toMatchObject({
        formula: "=SUM(Table1[[A]:[B]])", value: { kind: "number", value: expected }
      });
      expect(book.sheets[0]!.unsupportedRecords?.find(record => record.kind === "table")?.data).toEqual(table?.data);
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
