import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { renderCellText } from "@poe-code/spreadsheet-engine/formatting";
import { createSsconvertCommand } from "./commands.js";
import { createXlsxWriter } from "./codecs/xlsx.js";
import { readOdf } from "./codecs/odf.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { odsFormat } from "./formats/ods.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };

it.each(["Gnumeric_OpenCalc:openoffice", "Gnumeric_OpenCalc:odf"])("converts multi-section XLSX formats through ssconvert %s", async exportType => {
  const formats = ['#,##0.00_);[Red](#,##0.00)', '0.00;-0.00;"zero"', '_($* #,##0.00_);_($* (#,##0.00);_($* "-"??_);_(@_)'];
  const values = [1234.5, -2.25, 0, "label"];
  const cells = formats.flatMap((format, row) => values.map((value, column) => ({ row, column, format,
    value: typeof value === "string" ? { kind: "string" as const, value } : { kind: "number" as const, value } })));
  const input = await createXlsxWriter("2008")({ sheets: [{ id: "s", name: "Formats", cells }] }, [], context);
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, "/input.xlsx", input);
  const errors: string[] = [], cleanups: (() => void | Promise<void>)[] = [];
  try {
    const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs: fs, ...createCommandArguments(["-T", exportType, "input.xlsx", "output.ods"]),
      signal: context.signal, stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } }, registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const book = await readOdf(await readFuseFile(fs, "/output.ods"), context);
    expect(book.sheets[0]!.cells.map(cell => cell.value)).toEqual(cells.map(cell => cell.value));
    expect(await Promise.all(book.sheets[0]!.cells.map(cell => renderCellText(cell, book, context, "preserve")))).toEqual([
      "1,234.50 ", "(2.25)", "0.00 ", "label", "1234.50", "-2.25", "zero", "label",
      " $1,234.50 ", " $(2.25)", " $- ", " label "
    ]);
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
