import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each([
  ["=FV(-1,-2,1)", "#DIV/0!"],
  ["=FV(-1,-0.5,1)", "#DIV/0!"],
  ["=FV(-1,-2,1,100,1)", "#DIV/0!"],
  ["=ERROR.TYPE(FV(-1,-2,1))", 2],
  ["=FV(0,2,-10,100)", -80],
  ["=FV(-1,0,1,100)", -100],
  ["=FV(-1,2,1)", -1],
  ["=FV(-2,-2,0,100)", -100],
  ["=FV(-2,-0.5,1)", "#NUM!"],
  ["=FV(1,1024,1)", "#NUM!"],
  ["=FV(-1,-2,#N/A)", "#N/A"]
] as const)("classifies the FV singularity without changing other results: %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expected } : { kind: "error", value: expected });
});

// Reduced from the Excel-authored IronCalc reference (Apache-2.0), Sheet2!A1:
// https://github.com/ironcalc/IronCalc/blob/cbb40012a4e3a69a989058ce0e24e17438668522/xlsx/tests/calc_tests/FINANCIAL/FV.xlsx
it.each(["2006", "2008"] as const)("saves FV division errors and dependent error types in XLSX %s", async version => {
  const input = await readFile(new URL("./fixtures/fv-negative-periods.xlsx", import.meta.url));
  const original = Buffer.from(input);
  const book = await readXlsx(input, context);
  const before = structuredClone(book);
  expect(book.sheets[0]!.cells).toHaveLength(3);
  for (const cell of book.sheets[0]!.cells) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter(version)(calculated, [], context);
  expect(input).toEqual(original);
  expect(book).toEqual(before);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [address, row, column, expected] of [
    ["A1", 0, 0, "#DIV/0!"],
    ["B1", 0, 1, 2],
    ["A2", 1, 0, -80]
  ] as const) {
    const formula = before.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column)!.formula!;
    const value = typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected };
    expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column))
      .toMatchObject({ formula, value, cachedResult: value, formulaDirty: false });
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(xml.children.find(node => node.localName === "f")!.text.toLowerCase()).toBe(formula.slice(1).toLowerCase());
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(String(expected));
    expect(xml.attributes.find(attribute => attribute.localName === "t")?.value).toBe(typeof expected === "number" ? undefined : "e");
  }
});
