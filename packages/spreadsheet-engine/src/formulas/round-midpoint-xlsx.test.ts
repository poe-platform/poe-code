import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/ROUND_ROUNDUP_ROUNDDOWN.xlsx,
// Sheet1!A46:E46 caches 0.0063 / 0.0063 / 0.0062. This reduced input has no caches.
it("saves decimal midpoint results while retaining XLSX formulas, inputs, and rounding controls", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/round-midpoint.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(7);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const saved = (await readXlsx(bytes, context)).sheets[0]!;
  expect(saved.name).toBe("Finance");
  for (const original of book.sheets[0]!.cells) {
    const cell = saved.cells.find(cell => cell.row === original.row && cell.column === original.column)!;
    if (original.formula) {
      expect(cell.formula).toBe(original.formula);
      expect(cell.value.kind).toBe("number");
      expect(cell.cachedResult).toEqual(cell.value);
      expect(cell.formulaDirty).toBe(false);
    } else {
      expect(cell.value).toEqual(original.value);
    }
  }
  for (const [row, expected] of [[1, [0.0063, 0.0063, 0.0062]], [2, [1.235, 1.235, 1.234]]] as const) {
    for (const [index, value] of expected.entries()) {
      const address = `${String.fromCharCode(67 + index)}${row + 1}`;
      const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
      expect(xml.children.find(node => node.localName === "f")!.text).toBe(formulas.find(cell => cell.row === row && cell.column === index + 2)!.formula!.slice(1).toUpperCase());
      expect(Number(xml.children.find(node => node.localName === "v")!.text)).toBe(value);
      expect(saved.cells.find(cell => cell.row === row && cell.column === index + 2)!.value).toEqual({ kind: "number", value });
    }
  }
});
