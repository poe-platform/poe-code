import { readFile } from "node:fs/promises";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

it.each(["ROUND", "ROUNDUP", "ROUNDDOWN"])("preserves numeric and boolean arguments but rejects logical text in %s", name => {
  const rounded = name === "ROUNDDOWN" ? 1.2 : 1.3;
  const cases = [
    ['"TRUE",0', "#VALUE!"], ['"FALSE",0', "#VALUE!"],
    ['"true",0', "#VALUE!"], ['"FaLsE",0', "#VALUE!"],
    ['1.25,"TRUE"', "#VALUE!"], ['1.25,"FALSE"', "#VALUE!"],
    ['"TR"&"UE",0', "#VALUE!"], ['"bad",0', "#VALUE!"],
    ["TRUE,0", 1], ["FALSE,0", 0], ["1.25,TRUE", rounded], ["1.25,FALSE", name === "ROUNDUP" ? 2 : 1],
    ["1.25,1", rounded], ['"1.25","1"', rounded], ['"$1.25",1', rounded],
    ["A1,0", 0], ["#DIV/0!,0", "#DIV/0!"], ["1,#N/A", "#N/A"]
  ] as const;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells:
    cases.map(([args], row) => ({ row, column: 1, formula: `=${name}(${args})`, value: { kind: "blank" as const } }))
  }] }, context, true);
  for (const [row, [, value]] of cases.entries()) {
    expect(book.sheets[0]!.cells[row]!.value, `${name}(${cases[row]![0]})`).toEqual({
      kind: typeof value === "number" ? "number" : "error", value
    });
  }
});

it.each(["ROUND", "ROUNDUP", "ROUNDDOWN"])("preserves argument types in %s array formulas", name => {
  const rounded = name === "ROUNDDOWN" ? 1.2 : 1.3;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Arrays", cells: [
    { row: 0, column: 0, value: { kind: "boolean", value: true } },
    { row: 0, column: 1, value: { kind: "string", value: "TRUE" } },
    { row: 0, column: 2, value: { kind: "number", value: 1.25 } }
  ], formulaGroups: [
    { id: "numbers", kind: "array", expression: `=${name}(A1:C1,1)`,
      range: { startRow: 1, endRow: 1, startColumn: 0, endColumn: 2 } },
    { id: "digits", kind: "array", expression: `=${name}(1.25,A1:C1)`,
      range: { startRow: 2, endRow: 2, startColumn: 0, endColumn: 2 } },
    { id: "single", kind: "array", expression: `=${name}(B1:B1,0)`,
      range: { startRow: 3, endRow: 3, startColumn: 0, endColumn: 0 } }
  ] }] }, context, true);
  for (const [index, values] of [[1, "#VALUE!", rounded], [rounded, "#VALUE!", rounded], ["#VALUE!"]].entries()) {
    expect(book.sheets[0]!.cells.filter(cell => cell.row === index + 1).map(cell => cell.value)).toEqual(
      values.map(value => ({ kind: typeof value === "number" ? "number" : "error", value })));
  }
});

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// MATH_AND_TRIGONOMETRY/ROUND_ROUNDUP_ROUNDDOWN.xlsx, Sheet1!C91:E91.
it("recalculates uncached ROUND/ROUNDUP/ROUNDDOWN references and saves errors without losing inputs or formulas", async () => {
  const input = await readFile(new URL("./fixtures/round-input-types.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  const inputs = book.sheets[0]!.cells.filter(cell => !cell.formula);
  expect(formulas).toHaveLength(9);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const saved = await readXlsx(bytes, context);
  for (const inputCell of inputs) {
    expect(saved.sheets[0]!.cells.find(cell => cell.row === inputCell.row && cell.column === inputCell.column))
      .toMatchObject({ value: inputCell.value });
  }
  for (const formulaCell of formulas) {
    const value = formulaCell.row === 1 ? "#VALUE!" : formulaCell.row === 2 ? 1 : formulaCell.column === 4 ? 1.2 : 1.3;
    const expected = typeof value === "number"
      ? { kind: "number", value: expect.closeTo(value, 12) } : { kind: "error", value };
    const address = `${["C", "D", "E"][formulaCell.column - 2]}${formulaCell.row + 1}`;
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(xml.children.find(node => node.localName === "f")!.text.toLowerCase()).toBe(formulaCell.formula!.slice(1).toLowerCase());
    const cached = xml.children.find(node => node.localName === "v")!.text;
    if (typeof value === "number") expect(Number(cached)).toBeCloseTo(value, 12);
    else {
      expect(xml.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: "e" }));
      expect(cached).toBe(value);
    }
    expect(saved.sheets[0]!.cells.find(cell => cell.row === formulaCell.row && cell.column === formulaCell.column))
      .toMatchObject({ formula: formulaCell.formula, value: expected, cachedResult: expected, formulaDirty: false });
  }
});
