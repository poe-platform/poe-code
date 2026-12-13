import { describe, expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { Cell, Workbook } from "@poe-code/spreadsheet-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/DAYS_DAYS360.xlsx, Sheet1!H10/H11/H18/H21/H22.
const cases: [Cell["value"], number | string][] = [
  [{ kind: "number", value: 0.9999 }, 29],
  [{ kind: "number", value: 0.0001 }, 29],
  [{ kind: "number", value: 1e-15 }, 29],
  [{ kind: "string", value: "1" }, "#VALUE!"],
  [{ kind: "string", value: "0" }, "#VALUE!"],
  [{ kind: "boolean", value: true }, 29],
  [{ kind: "boolean", value: false }, 30],
  [{ kind: "number", value: -0.0001 }, 29],
  [{ kind: "number", value: 0 }, 30],
  [{ kind: "blank" }, 30],
  [{ kind: "error", value: "#DIV/0!" }, "#DIV/0!"]
];

function workbook(dateSystem: "1900" | "1904"): Workbook {
  return { dateSystem, sheets: [{ id: "s", name: "Checks", cells: cases.flatMap(([value], row) => [
    { row, column: 0, value },
    { row, column: 1, formula: `=DAYS360(DATE(2025,1,1),DATE(2025,1,31),A${row + 1})`, value: { kind: "blank" } }
  ]) }] };
}

describe.each(["1900", "1904"] as const)("DAYS360 logical methods (%s)", dateSystem => {
  it("recalculates references without changing inputs or formulas", () => {
    const book = workbook(dateSystem), output = recalculateWorkbook(book, context, true);
    for (const [row, [input, expected]] of cases.entries()) {
      expect(output.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)!.value).toEqual(input);
      expect(output.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({
        formula: book.sheets[0]!.cells[row * 2 + 1]!.formula,
        value: { kind: typeof expected === "number" ? "number" : "error", value: expected }
      });
    }
  });

  it("preserves live formulas and freshly calculated caches through XLSX", async () => {
    const original = workbook(dateSystem);
    const input = await readXlsx(await createXlsxWriter("2008")(original, [], context), context);
    const calculated = recalculateWorkbook(input, context, true);
    const bytes = await createXlsxWriter("2008")(calculated, [], context);
    const saved = await readXlsx(bytes, context);
    const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
    const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
    for (const [row, [source, expected]] of cases.entries()) {
      expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 0)?.value ?? { kind: "blank" }).toEqual(source);
      const cell = cells.find(node => node.attributes.some(attr => attr.localName === "r" && attr.value === `B${row + 1}`))!;
      expect(cell.children.find(node => node.localName === "f")!.text.toUpperCase()).toBe(`_XLFNGNUMERIC.DAYS360(_XLFNGNUMERIC.DATE(2025,1,1),_XLFNGNUMERIC.DATE(2025,1,31),A${row + 1})`);
      expect(cell.children.find(node => node.localName === "v")!.text).toBe(String(expected));
      if (typeof expected === "string") expect(cell.attributes.find(attr => attr.localName === "t")!.value).toBe("e");
      const value = { kind: typeof expected === "number" ? "number" : "error", value: expected };
      expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)).toMatchObject({
        formula: input.sheets[0]!.cells.find(cell => cell.row === row && cell.column === 1)!.formula, value, cachedResult: value
      });
    }
  });
});
