import { expect, it } from "vitest";
import { utils, write } from "@e965/xlsx";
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

// Excel 16 results documented in https://github.com/ironcalc/IronCalc/pull/1682.
// The first two are also cached in FINANCIAL/1682.xlsx, B10 and B9.
const reduced = [
  ["COUPDAYS(DATE(2024,1,15),DATE(2026,8,30),2,1)", 184],
  ["COUPDAYS(DATE(2024,4,1),DATE(2026,8,31),2,1)", 182],
  ["COUPNCD(DATE(2024,4,1),DATE(2026,8,31),2,1)-COUPPCD(DATE(2024,4,1),DATE(2026,8,31),2,1)", 184],
  ["COUPDAYS(DATE(2025,1,10),DATE(2027,8,29),2,1)", 181],
  ["COUPDAYS(DATE(2026,8,27),DATE(2027,2,28),2,1)", 181],
  ["COUPDAYS(DATE(2024,1,15),DATE(2026,8,30),2,0)", 180]
] as const;

it.each([
  ...reduced,
  ["COUPDAYS(DATE(2024,1,15),DATE(2026,8,31),2,1)", 184],
  ["COUPDAYS(DATE(2024,1,10),DATE(2026,5,31),4,1)", 92],
  ["COUPDAYS(DATE(2026,4,29),DATE(2027,1,30),4,1)", 89],
  ["COUPDAYS(DATE(2026,5,28),DATE(2027,5,29),4,1)", 92],
  ["COUPDAYS(DATE(2025,6,1),DATE(2028,2,29),1,1)", 365],
  ["COUPDAYS(DATE(2027,6,1),DATE(2028,2,29),1,1)", 366],
  ["COUPDAYS(DATE(2024,4,1),DATE(2024,8,31),2,1)", 184],
  ["COUPDAYS(DATE(2024,8,28),DATE(2026,8,31),2,1)", 184],
  ["COUPDAYS(DATE(2024,1,15),DATE(2026,8,30),2,2)", 180],
  ["COUPDAYS(DATE(2024,1,15),DATE(2026,8,30),2,3)", 182.5],
  ["COUPDAYS(DATE(2024,1,15),DATE(2026,8,30),2,4)", 180],
  ["COUPPCD(DATE(2024,4,1),DATE(2026,8,31),2,1)", 45351],
  ["COUPNCD(DATE(2024,4,1),DATE(2026,8,31),2,1)", 45535],
  ["COUPPCD(DATE(2024,1,15),DATE(2026,8,30),2,1)", 45168],
  ["COUPNCD(DATE(2024,1,15),DATE(2026,8,30),2,1)", 45351],
  ["COUPDAYBS(DATE(2024,1,15),DATE(2026,8,30),2,1)", 138],
  ["COUPDAYSNC(DATE(2024,1,15),DATE(2026,8,30),2,1)", 45],
  ["COUPNUM(DATE(2024,1,15),DATE(2026,8,30),2,1)", 6],
  ["PRICE(DATE(2024,4,1),DATE(2026,8,31),0.05,0.06,100,2,1)", 97.77895184075945],
  ["PRICE(DATE(2024,1,15),DATE(2026,8,30),0.05,0.06,100,2,1)", 97.59915799653675],
  ["YIELD(DATE(2024,1,15),DATE(2026,8,30),0.05,97,100,2,1)", 0.06254890972663979],
  ["DURATION(DATE(2024,1,15),DATE(2026,8,30),0.05,0.06,2,1)", 2.442953412259747],
  ["MDURATION(DATE(2024,1,15),DATE(2026,8,30),0.05,0.06,2,1)", 2.371799429378395],
  ["PRICE(DATE(2024,1,10),DATE(2026,5,30),0.05,0.06,100,4,1)", 97.78880988515205],
  ["YIELD(DATE(2024,1,10),DATE(2026,5,30),0.05,97,100,4,1)", 0.06363322104940268],
  ["DURATION(DATE(2024,1,10),DATE(2026,5,30),0.05,0.06,4,1)", 2.250993014483204],
  ["MDURATION(DATE(2024,1,10),DATE(2026,5,30),0.05,0.06,4,1)", 2.217727107865226]
] as const)("uses the Excel coupon convention for %s", (formula, expected) => {
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Finance", cells: [
    { row: 0, column: 0, formula: `=${formula}`, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "number", value: expect.closeTo(expected, 9) });
});

it("preserves inputs, live coupon formulas, and numeric/error caches through XLSX", async () => {
  const formulas = [...reduced, ["COUPDAYS(A1,B1,C1,D1)", 182],
    ["COUPDAYS(A1,A1,C1,D1)", "#NUM!"], ["COUPDAYS(A1,B1,3,D1)", "#NUM!"]] as const;
  const sheet = utils.aoa_to_sheet([[45383, 46265, 2, 1], ["Coupon inputs", true]]);
  formulas.forEach(([f], row) => { sheet[`G${row + 1}`] = { t: "n", f }; });
  sheet["!ref"] = `A1:G${formulas.length}`;
  const source = utils.book_new(); utils.book_append_sheet(source, sheet, "Finance");
  const input = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const cell of input.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(input, context, true), [], context);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const source of input.sheets[0]!.cells.filter(cell => !cell.formula)) {
    expect(saved.sheets[0]!.cells.find(cell => cell.row === source.row && cell.column === source.column)!.value).toEqual(source.value);
  }
  for (const [row, [formula, expected]] of formulas.entries()) {
    const value = typeof expected === "number" ? { kind: "number", value: expected } : { kind: "error", value: expected };
    expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 6))
      .toMatchObject({ value, cachedResult: value, formulaDirty: false });
    const xml = cells.find(node => node.attributes.some(attr => attr.localName === "r" && attr.value === `G${row + 1}`))!;
    expect(xml.children.find(node => node.localName === "f")!.text.toUpperCase()).toBe(formula);
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(String(expected));
    expect(xml.attributes.find(attr => attr.localName === "t")?.value === "e").toBe(typeof expected === "string");
  }
});
