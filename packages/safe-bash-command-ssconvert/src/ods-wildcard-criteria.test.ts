import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { createXlsxWriter } from "@poe-code/xlsx-ast";
import { defaultSsconvertLimits, type CapabilityContext } from "@poe-code/spreadsheet-engine";
import { readOdf } from "@poe-code/spreadsheet-format-ods/odf";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { odsFormat } from "./formats/ods.js";
import { xlsxFormat } from "./formats/xlsx.js";

it("exports XLSX wildcard criteria through the published ODS dependency", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  const cleanups: (() => void | Promise<void>)[] = [], errors: string[] = [];
  const context: CapabilityContext = { signal, own(cleanup) { cleanups.push(cleanup); },
    environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
  try {
    const input = await createXlsxWriter("2008")({ sheets: [{ id: "data", name: "Data", cells: [
      { row: 0, column: 0, value: { kind: "string", value: "Label" } },
      { row: 0, column: 1, value: { kind: "string", value: "Amount" } },
      { row: 0, column: 3, value: { kind: "string", value: "Label" } },
      { row: 1, column: 3, value: { kind: "string", value: "a~*" } },
      ...["a*", "a?", "a~", "alpha"].map((value, row) =>
        ({ row: row + 1, column: 0, value: { kind: "string" as const, value } })),
      ...[10, 20, 30, 40].map((value, row) =>
        ({ row: row + 1, column: 1, value: { kind: "number" as const, value } })),
      ...['=COUNTIF(A2:A5,"a~*")', '=SUMIF(A2:A5,"a~*",B2:B5)', '=DSUM(A1:B5,"Amount",D1:D2)',
        '=COUNTIF(A2:A5,"a?")', '=SUMIF(A2:A5,"a*",B2:B5)', '=COUNTIF(A2:A5,"alpha")',
        '=SUM(B2:B5)'].map((formula, row) => ({ row, column: 5, formula, value: { kind: "blank" as const } }))
    ] }] }, [], context);
    await writeFuseFile(fs, "/input.xlsx", input);
    const result = await createSsconvertCommand({ formats: [xlsxFormat, odsFormat] }).execute({
      command: "ssconvert", cwd: "/", env: {}, fs, signal,
      ...createCommandArguments(["--recalc", "input.xlsx", "output.ods"]),
      stdin: toByteSource(""), stdout: { async write() {} },
      stderr: { async write(bytes) { errors.push(new TextDecoder().decode(bytes)); } },
      registerCleanup(cleanup) { cleanups.push(cleanup); }
    });
    expect(result.exitCode, errors.join("")).toBe(0);
    const output = await readFuseFile(fs, "/output.ods");
    const xml = new TextDecoder().decode(readZipArchiveEntries(output).get("content.xml"));
    expect(xml).toContain('table:use-wildcards="true"');
    expect(xml).toContain('table:use-regular-expressions="false"');
    const book = await readOdf(output, context);
    expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
      .toEqual([1, 10, 10, 3, 100, 1, 100].map(value => ({ kind: "number", value })));
    expect(await readFuseFile(fs, "/input.xlsx")).toEqual(input);
  } finally { for (const cleanup of cleanups.reverse()) await cleanup(); }
});
