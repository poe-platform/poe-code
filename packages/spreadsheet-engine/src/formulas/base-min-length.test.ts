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

it.each([
  ["BASE(5,2)", "101"], ["BASE(5,2,0)", "101"],
  ["BASE(5,2,2)", "101"], ["BASE(5,2,3)", "101"],
  ["BASE(5,2,5)", "00101"], ["BASE(5,2,5.9)", "00101"],
  ["BASE(16,7,20)", "0".repeat(18) + "22"],
  ["BASE(5,2,255)", "0".repeat(252) + "101"],
  ["BASE(0,2,0)", "0"], ["BASE(35,36,2)", "0Z"],
  ["BASE(5,2,-1)", "#NUM!"], ["BASE(5,2,256)", "#NUM!"],
  ["BASE(5,2,1/0)", "#DIV/0!"],
  ["DEC2BIN(5,2)", "#NUM!"], ["DEC2BIN(5,11)", "#NUM!"],
  ["DEC2BIN(5,5)", "00101"],
  ["DEC2HEX(255,1)", "#NUM!"], ["DEC2HEX(255,11)", "#NUM!"],
  ["DEC2HEX(255,4)", "00FF"],
  ["DEC2OCT(8,1)", "#NUM!"], ["DEC2OCT(8,11)", "#NUM!"],
  ["DEC2OCT(8,4)", "0010"]
])("calculates %s with its own padding rules", (formula, value) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: value.startsWith("#") ? "error" : "string", value });
});

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/BASE_DECIMAL.xlsx, BASE!E12/E44/E46/E47/E48.
it("recalculates uncached BASE formulas and preserves text caches, live formulas and typed inputs in XLSX", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/base-min-length.xlsx", import.meta.url)), context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  const inputs = book.sheets[0]!.cells.filter(cell => !cell.formula);
  expect(formulas).toHaveLength(6);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const expected = ["101", "101", "0".repeat(18) + "22", "0".repeat(252) + "101", "#NUM!", "00101"];
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const saved = await readXlsx(bytes, context);
  for (const input of inputs) {
    expect(saved.sheets[0]!.cells.find(cell => cell.row === input.row && cell.column === input.column))
      .toMatchObject({ value: input.value });
  }
  for (const [index, formula] of formulas.entries()) {
    const value = expected[index]!;
    const result = { kind: value.startsWith("#") ? "error" : "string", value };
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `D${formula.row + 1}`))!;
    expect(xml.children.find(node => node.localName === "f")!.text.toLowerCase()).toBe("_xlfn." + formula.formula!.slice(1).toLowerCase());
    expect(xml.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: result.kind === "error" ? "e" : "str" }));
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(value);
    expect(saved.sheets[0]!.cells.find(cell => cell.row === formula.row && cell.column === formula.column))
      .toMatchObject({ formula: formula.formula, value: result, cachedResult: result, formulaDirty: false });
  }
});
