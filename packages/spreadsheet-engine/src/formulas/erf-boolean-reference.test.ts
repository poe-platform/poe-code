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

it.each([true, false])("rejects Boolean %s references in both ERF bounds and ERFC", value => {
  const formulas = ["ERF(A1)", "ERF(A1,1)", "ERF(0,A1)", "ERFC(A1)", "ERF(A1:A1)", "ERFC(A1:A1)"];
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, value: { kind: "boolean", value } },
    ...formulas.map((formula, row) => ({ row, column: 1, formula: `=${formula}`, value: { kind: "blank" as const } }))
  ] }] }, context, true);
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 1).map(cell => cell.value))
    .toEqual(formulas.map(() => ({ kind: "error", value: "#VALUE!" })));
});

it.each([
  ["ERF(1)", 0.8427007929497149], ["ERFC(1)", 0.15729920705028513],
  ["ERF(0,1)", 0.8427007929497149], ["ERF(0)", 0], ["ERFC(0)", 1],
  ["ERF(-1)", -0.8427007929497149], ["ERFC(-1)", 1.8427007929497148],
  ["ERF(1/0)", "#DIV/0!"], ["ERFC(1/0)", "#DIV/0!"],
  ["ERF(0,NA())", "#N/A"], ["ERF(NA(),1)", "#N/A"]
] as const)("preserves numeric results and error propagation for %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Sheet1", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
    ? { kind: "number", value: expect.closeTo(expected, 14) } : { kind: "error", value: expected });
});

// Reduced cache-free fixture from IronCalc (Apache-2.0), revision
// cbb40012a4e3a69a989058ce0e24e17438668522, xlsx/tests/calc_tests/ENGINEERING/ERFs.xlsx.
// The original Sheet1!C15:G15 caches #VALUE! for all five Boolean-reference formulas.
it("recalculates ERF, ERFC and PRECISE aliases in XLSX without changing formulas or inputs", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/erf-boolean-reference.xlsx", import.meta.url)), context);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = await readXlsx(bytes, context);
  const sheet = saved.sheets[0]!;
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const xmlCells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const expected = ["#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!", "#VALUE!",
    0.8427007929497149, 0.15729920705028513, 0.8427007929497149, "#DIV/0!"];
  expect(book.sheets[0]!.cells.filter(cell => cell.column === 1)).toHaveLength(expected.length);
  for (const [row, result] of expected.entries()) {
    const value = typeof result === "number" ? { kind: "number", value: expect.closeTo(result, 14) } : { kind: "error", value: result };
    expect(sheet.cells.find(cell => cell.row === row && cell.column === 1))
      .toMatchObject({ value, cachedResult: value, formulaDirty: false });
    const xml = xmlCells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `B${row + 1}`))!;
    if (typeof result === "string") {
      expect(xml.attributes.find(attribute => attribute.localName === "t")?.value).toBe("e");
      expect(xml.children.find(node => node.localName === "v")!.text).toBe(result);
    } else {
      expect(xml.attributes.find(attribute => attribute.localName === "t")?.value).not.toBe("e");
      expect(Number(xml.children.find(node => node.localName === "v")!.text)).toBeCloseTo(result, 14);
    }
  }
  for (const cell of book.sheets[0]!.cells) {
    const savedCell = sheet.cells.find(candidate => candidate.row === cell.row && candidate.column === cell.column)!;
    if (cell.formula) expect(savedCell.formula).toBe(cell.formula);
    else expect(savedCell.value).toEqual(cell.value);
  }
});
