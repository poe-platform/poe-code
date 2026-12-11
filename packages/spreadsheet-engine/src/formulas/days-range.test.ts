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

it.each(["1900", "1904"] as const)("bounds DAYS and DAYS360 dates in the %s calendar", dateSystem => {
  const last = dateSystem === "1900" ? 2958465 : 2957003;
  for (const name of ["DAYS", "DAYS360"]) {
    for (const [args, value] of [
      ["-5,-10", "#NUM!"], ["-45658.5,-45659.5", "#NUM!"],
      ["-0.1,0", "#NUM!"], ["0,-0.1", "#NUM!"],
      [`${last + 1},${last}`, "#NUM!"], [`${last},${last + 1}`, "#NUM!"],
      [`${last},${last}`, 0], [`${last + 0.5},${last}`, 0],
      ["0,0", 0], ["Z1,0", 0], ["0,Z1", 0], ["Z1,Z2", 0],
      ["9,6", name === "DAYS" ? 3 : -3],
      ["6,9", name === "DAYS" ? -3 : 3],
      ['"invalid",0', "#VALUE!"], ["#DIV/0!,0", "#DIV/0!"]
    ] as const) {
      const formula = `=${name}(${args})`;
      const calculated = recalculateWorkbook({ dateSystem, sheets: [{ id: "s", name: "Checks", cells: [
        { row: 0, column: 0, formula, value: { kind: "blank" } }
      ] }] }, context, true);
      expect(calculated.sheets[0]!.cells[0]!.value, formula).toEqual({
        kind: typeof value === "number" ? "number" : "error", value
      });
    }
  }
});

// Reduced Excel oracle from IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// DATE_AND_TIME/DAYS_DAYS360.xlsx, C25/D25/C60/D60/C63/D63.
it("saves NUM caches and numeric controls while retaining DAYS inputs and live formulas", async () => {
  const book = await readXlsx(await readFile(new URL("./fixtures/days-range.xlsx", import.meta.url)), context);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = await readXlsx(bytes, context);
  for (const cell of book.sheets[0]!.cells) {
    const value = cell.formula ? cell.row === 4
      ? { kind: "number", value: 3 } : { kind: "error", value: "#NUM!" } : cell.value;
    expect(saved.sheets[0]!.cells.find(item => item.row === cell.row && item.column === cell.column))
      .toMatchObject({ value, ...(cell.formula ? { formula: cell.formula, cachedResult: value, formulaDirty: false } : {}) });
  }
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const column of ["C", "D"]) for (const row of [2, 3, 4, 5]) {
    const cell = cells.find(node => node.attributes.some(attr => attr.localName === "r" && attr.value === `${column}${row}`))!;
    expect(cell.children.find(node => node.localName === "f")!.text.toUpperCase()).toContain(column === "C" ? "DAYS(" : "DAYS360(");
    expect(cell.children.find(node => node.localName === "v")!.text).toBe(row === 5 ? "3" : "#NUM!");
    if (row !== 5) expect(cell.attributes.find(attr => attr.localName === "t")!.value).toBe("e");
  }
});
