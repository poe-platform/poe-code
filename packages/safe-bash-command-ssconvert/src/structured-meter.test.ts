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

it.each([false, true])("recalculates current-row meter references after conversion (recalc=%s)", async recalc => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/meter.xlsx", new Uint8Array(await readFile(new URL("./fixtures/structured-meter.xlsx", import.meta.url))));
  const errors: string[] = [];
  const cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs,
      ...createCommandArguments([...(recalc ? ["--recalc"] : []), "meter.xlsx", "saved.xlsx"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readXlsx(await readFuseFile(fs, "/saved.xlsx"), context);
    const meter = output.sheets.find(sheet => sheet.name === "Meter")!;
    expect(meter.cells.find(cell => cell.row === 2 && cell.column === 2)).toMatchObject({
      formula: "=ReadingTable[[#This Row],[Reading]]-B2", value: { kind: "number", value: 10 }
    });
    const edited = setCellText(output, { sheet: meter.id, startRow: 2, endRow: 2, startColumn: 1, endColumn: 1 }, "150", context);
    expect(edited.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 2)?.formulaDirty).toBe(true);
    const calculated = recalculateWorkbook(edited, context);
    expect(calculated.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 2)?.value).toEqual({ kind: "number", value: 40 });
    const saved = await readXlsx(await createXlsxWriter("2008")(calculated, [], context), context);
    expect(saved.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 2)).toMatchObject({
      formula: "=ReadingTable[[#This Row],[Reading]]-B2", value: { kind: "number", value: 40 }
    });
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
