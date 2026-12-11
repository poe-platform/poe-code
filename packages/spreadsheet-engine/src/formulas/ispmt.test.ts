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
  ["1,2,0,3", "#DIV/0!"], ["1,2,,3", "#DIV/0!"],
  ["0,0,0,0", "#DIV/0!"], ["1,2,FALSE,3", "#DIV/0!"],
  ["TRUE,7,TRUE,4", 24], ["-10,-5,-9,-1", -4.444444444444445],
  ["-20,1000,3,120", -797600], ["5.7,-4.9,3.4,8.9", -123.8408823529412],
  [".1,1.9,3.9,100", -5.128205128205129],
  [".1,-1,3,100", -13.333333333333334], [".1,4,3,100", 3.3333333333333326],
  [".1,.25,.5,100", -5], [".01,0,12,120000", -1200],
  [".01,1,12,120000", -1100], [".01,11,12,120000", -100],
  [".01,12,12,120000", 0], ["0,0,12,120000", 0],
  ["#N/A,2,3,4", "#N/A"], ["1,#VALUE!,3,4", "#VALUE!"],
  ["1,2,#REF!,4", "#REF!"], ["1,2,3,#DIV/0!", "#DIV/0!"]
] as const)("evaluates ISPMT(%s) without rounding or bounding periods", (args, expected) => {
  const formula = `=ISPMT(${args})`;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]).toMatchObject({ formula, value: typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 9) } : { kind: "error", value: expected } });
});

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/ISPMT.xlsx, Sheet1!E4:E6/E9/E13:E15.
it("recalculates uncached ISPMT references and preserves inputs, formulas, and XLSX caches", async () => {
  const input = await readFile(new URL("./fixtures/ispmt.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  const inputs = book.sheets[0]!.cells.filter(cell => !cell.formula);
  expect(formulas).toHaveLength(8);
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
  expect(saved.sheets[0]!.cells.find(cell => cell.row === 2 && cell.column === 2)?.value ?? { kind: "blank" })
    .toEqual({ kind: "blank" });
  const expected = ["#DIV/0!", "#DIV/0!", 24, -4.444444444444445, -797600, -123.8408823529412, -1200, -1100];
  for (const formulaCell of formulas) {
    const value = expected[formulaCell.row - 1]!;
    const result = typeof value === "number"
      ? { kind: "number", value: expect.closeTo(value, 9) } : { kind: "error", value };
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `E${formulaCell.row + 1}`))!;
    expect(xml.children.find(node => node.localName === "f")!.text.toUpperCase()).toBe(formulaCell.formula!.slice(1).toUpperCase());
    const cached = xml.children.find(node => node.localName === "v")!.text;
    if (typeof value === "number") expect(Number(cached)).toBeCloseTo(value, 9);
    else {
      expect(xml.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: "e" }));
      expect(cached).toBe(value);
    }
    expect(saved.sheets[0]!.cells.find(cell => cell.row === formulaCell.row && cell.column === formulaCell.column))
      .toMatchObject({ formula: formulaCell.formula, value: result, cachedResult: result, formulaDirty: false });
  }
});
