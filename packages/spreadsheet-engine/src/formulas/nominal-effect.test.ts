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

it.each(["NOMINAL", "EFFECT"])("rejects boolean arguments and preserves numeric rules in %s", name => {
  const cases = [
    ["TRUE,2", "#VALUE!"], ["FALSE,2.9", "#VALUE!"],
    ["10,TRUE", "#VALUE!"], ["10,FALSE", "#VALUE!"],
    ["{TRUE},2", "#VALUE!"], ["10,{FALSE}", "#VALUE!"],
    ["0.1,2", name === "NOMINAL" ? 0.0976176963403031 : 0.1025],
    ["0.1,2.9", name === "NOMINAL" ? 0.0976176963403031 : 0.1025],
    ["10,1", 10], ["0,2", "#NUM!"], ["-0.1,2", "#NUM!"],
    ["0.1,0.9", "#NUM!"], ["0.1,-2", "#NUM!"],
    ["#DIV/0!,2", "#DIV/0!"], ["0.1,#N/A", "#N/A"]
  ] as const;
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells:
    cases.map(([args], row) => ({ row, column: 0, formula: `=${name}(${args})`, value: { kind: "blank" as const } }))
  }] }, context, true);
  for (const [row, [, value]] of cases.entries()) {
    expect(book.sheets[0]!.cells[row]!.value, `${name}(${cases[row]![0]})`).toEqual(typeof value === "number"
      ? { kind: "number", value: expect.closeTo(value, 12) } : { kind: "error", value });
  }
});

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/NOMINAL_EFFECT.xlsx, Sheet1!C20:F21.
it("recalculates uncached NOMINAL/EFFECT references and saves errors without losing inputs or formulas", async () => {
  const input = await readFile(new URL("./fixtures/nominal-effect.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  const inputs = book.sheets[0]!.cells.filter(cell => !cell.formula);
  expect(formulas).toHaveLength(6);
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
    const value = formulaCell.row < 3 ? "#VALUE!" : formulaCell.column === 2 ? 0.0976176963403031 : 0.1025;
    const expected = typeof value === "number"
      ? { kind: "number", value: expect.closeTo(value, 12) } : { kind: "error", value };
    const address = `${formulaCell.column === 2 ? "C" : "D"}${formulaCell.row + 1}`;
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
