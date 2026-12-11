import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(["1900", "1904"] as const)("normalizes the boundary second while preserving time parsing in the %s calendar", dateSystem => {
  const cases = [
    ["23:59:60", 0], ["24:00:00", 0], ["23:59:59", 86399 / 86400], ["12:00:00", 0.5],
    ["12:34:60", 45300 / 86400], ["11:59:60 PM", 0],
    ["23:59:59.5", 86399.5 / 86400], ["4:05:20 pm", 57920 / 86400],
    ["12:00 AM", 0], ["12:00 PM", 0.5],
    ["2026-11-28 23:59:60", 0], ["November 28, 2026 12:00:00", 0.5],
    ...["23:59:61", "0:0:86400", "23:60:00", "13:00 PM", "4::35", ":35", "4:35 PMx",
      "23:59:-1", "23:59:60junk", "23:59:60:00", "2026-11-31 23:59:60",
      "2026-11-28 25:00:00", "2026-11-28 86400"
    ].map(text => [text, "#VALUE!"] as const)
  ] as const;
  const output = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Times", cells:
    cases.flatMap(([text], row) => [
      { row, column: 0, value: { kind: "string" as const, value: text } },
      { row, column: 1, formula: `=TIMEVALUE(A${row + 1})`, value: { kind: "blank" as const } }
    ])
  }] }, context, true);
  const results = output.sheets[0]!.cells.filter(cell => cell.column === 1);
  for (const [index, [text, expected]] of cases.entries()) {
    expect(results[index]!.value, text).toEqual({ kind: typeof expected === "number" ? "number" : "error", value: expected });
  }
});

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/DATE_AND_TIME/TIMEVALUE.xlsx, TIMEVALUE!B42 caches 0.
it("recalculates midnight overflow in XLSX and preserves formulas and input strings", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/timevalue-overflow.xlsx", import.meta.url)), context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(4);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [index, expected] of [0, 0, 86399 / 86400, 0.5].entries()) {
    const row = index + 1, formula = formulas[index]!.formula;
    const value = { kind: "number", value: expected };
    expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)!.value)
      .toEqual(book.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)!.value);
    expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1))
      .toMatchObject({ formula, value, cachedResult: value, formulaDirty: false });
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `B${row + 1}`))!;
    expect(xml.attributes.find(attribute => attribute.localName === "t")?.value).not.toBe("e");
    expect(xml.children.find(node => node.localName === "f")!.text).toBe(`TIMEVALUE(A${row + 1})`);
    expect(Number(xml.children.find(node => node.localName === "v")!.text)).toBe(expected);
  }
});
