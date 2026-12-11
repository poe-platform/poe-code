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
  ["99,TRUE", "XCIX"], ["99,FALSE", "IC"],
  ["99,{TRUE}", "XCIX"], ["99,{FALSE}", "IC"],
  ["99,1=1", "XCIX"], ["99,1=0", "IC"],
  ["99", "XCIX"], ["99,0", "XCIX"], ["99,1", "VCIV"],
  ["999,0", "CMXCIX"], ["999,1", "LMVLIV"], ["999,2", "XMIX"],
  ["999,3", "VMIV"], ["999,4", "IM"], ["999,TRUE", "CMXCIX"], ["999,FALSE", "IM"],
  ["99.9,1.9", "VCIV"], ["0,FALSE", ""], ["3999,TRUE", "MMMCMXCIX"],
  ["-1,TRUE", "#VALUE!"], ["4000,FALSE", "#VALUE!"],
  ["99,-1", "#VALUE!"], ["99,5", "#VALUE!"],
  ["#DIV/0!,TRUE", "#DIV/0!"], ["99,#N/A", "#N/A"]
])("evaluates ROMAN(%s) as %s", (args, value) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: `=ROMAN(${args})`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: value.startsWith("#") ? "error" : "string", value });
});

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/ARABIC_ROMAN.xlsx, ROMAN!L1:M1 and L6:M6.
it("recalculates boolean ROMAN references and saves XLSX caches without changing formulas or input types", async () => {
  const input = await readFile(new URL("./fixtures/roman-booleans.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  const inputs = book.sheets[0]!.cells.filter(cell => !cell.formula);
  expect(formulas).toHaveLength(3);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  expect(inputs.filter(cell => cell.row === 1).map(cell => cell.value)).toEqual([
    { kind: "number", value: 99 }, { kind: "boolean", value: true },
    { kind: "boolean", value: false }, { kind: "number", value: 1 }
  ]);

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const saved = await readXlsx(bytes, context);
  for (const inputCell of inputs) {
    expect(saved.sheets[0]!.cells.find(cell => cell.row === inputCell.row && cell.column === inputCell.column))
      .toMatchObject({ value: inputCell.value });
  }
  for (const [index, value] of ["XCIX", "IC", "VCIV"].entries()) {
    const formulaCell = formulas[index]!;
    const expected = { kind: "string", value };
    const address = `${["B", "C", "D"][index]}3`;
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(xml.children.find(node => node.localName === "f")!.text.toLowerCase()).toBe(formulaCell.formula!.slice(1).toLowerCase());
    expect(xml.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: "str" }));
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(value);
    expect(saved.sheets[0]!.cells.find(cell => cell.row === formulaCell.row && cell.column === formulaCell.column))
      .toMatchObject({ formula: formulaCell.formula, value: expected, cachedResult: expected, formulaDirty: false });
  }
});
