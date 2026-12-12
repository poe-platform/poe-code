import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs/core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createSsconvertCommand } from "./commands.js";
import { defaultSsconvertLimits } from "./engine.js";
import { readXlsx } from "./codecs/xlsx.js";
import { xlsxFormat } from "./formats/xlsx.js";
import { recalculateWorkbook } from "./formulas/evaluator.js";
import type { CapabilityContext } from "./contracts.js";
import type { CellValue, Workbook } from "./workbook.js";

const context: CapabilityContext = {
  signal: new AbortController().signal,
  environment: { env: {}, locale: "C", timezone: "UTC" },
  limits: { inputBytes: 1000000, outputBytes: 1000000, cells: 100, sheets: 10, operations: 100, workbookWork: 100000 },
  own() {}
};
const n = (value: number): CellValue => ({ kind: "number", value });
const ref: CellValue = { kind: "error", value: "#REF!" };

it.each<[string, CellValue]>([
  ["=INDEX({5500,6200,7100},2)", n(6200)],
  ["=INDEX(B2:D2,2)", n(6200)],
  ["=INDEX(quarterly,2)", n(6200)],
  ["=COLUMN(INDEX(B2:D2,2))", n(3)],
  ["=ROW(INDEX(B2:D2,2))", n(2)],
  ["=SUM(INDEX(B2:D2,2):D2)", n(13300)],
  ["=INDEX({5500,6200,7100},1)", n(5500)],
  ["=INDEX({5500,6200,7100},3)", n(7100)],
  ["=INDEX({5500,6200,7100},4)", ref],
  ["=INDEX(B2:D2,4)", ref],
  // Zero selects the whole row; A6 has no scalar intersection with B2:D2.
  ["=INDEX(B2:D2,0)", { kind: "error", value: "#VALUE!" }],
  ["=SUM(INDEX(B2:D2,0))", n(18800)],
  ["=INDEX(B2:D2,-1)", ref],
  ["=INDEX({5500;6200;7100},2)", n(6200)],
  ["=INDEX(B2:B3,2)", n(8000)],
  ["=INDEX({5500,6200,7100},1,2)", n(6200)],
  ["=INDEX(B2:D2,1,2)", n(6200)],
  ["=INDEX({5500,6200,7100},2,1)", ref],
  ["=INDEX(B2:D2,2,1)", ref],
  ["=INDEX(B2:D3,2)", n(8000)],
  ["=INDEX({5500,6200;8000,9000},2)", n(8000)]
])("selects INDEX coordinates for %s", (formula, expected) => {
  const book: Workbook = {
    names: [{ name: "quarterly", expression: "=Report!$B$2:$D$2" }],
    sheets: [{ id: "report", name: "Report", cells: [
      ...[5500, 6200, 7100].map((value, index) => ({ row: 1, column: index + 1, value: n(value) })),
      { row: 2, column: 1, value: n(8000) },
      { row: 5, column: 0, formula, value: n(999) }
    ] }]
  };
  expect(recalculateWorkbook(book, context, true).sheets[0]!.cells.at(-1)!.value).toEqual(expected);
});

// The fixture caches 6200 for both single-row INDEX forms and the explicit
// row-and-column control; Gnumeric and LibreOffice independently agree.
it("preserves the second quarterly budget when recalculating XLSX", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/input.xlsx", new Uint8Array(await readFile(new URL("./fixtures/index-row.xlsx", import.meta.url))));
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
    const output = await readXlsx(await readFuseFile(fs, "/result.xlsx"), { ...context, limits: defaultSsconvertLimits });
    const report = output.sheets.find(sheet => sheet.name === "Report")!;
    for (const [row, formula] of [
      "=EXCEL.INDEX({5500,6200,7100},2)", "=EXCEL.INDEX(Invoices!A1:C1,2)", "=EXCEL.INDEX(Invoices!A1:C1,1,2)"
    ].entries()) {
      expect(report.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({
        formula, value: n(6200), cachedResult: n(6200)
      });
    }
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
  }
});
