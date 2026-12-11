import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/MATH_AND_TRIGONOMETRY/FLOOR_CEILING.xlsx, FLOOR!E97 onward.
it("saves Excel FLOOR.MATH formulas and newly calculated caches from uncached XLSX input", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/floor-math.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(8);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const saved = await readXlsx(bytes, context);
  for (const [index, expected] of [7, -14, -14, -7, -7, -8, 0, 0.07].entries()) {
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `B${index + 2}`))!;
    expect(xml.children.find(node => node.localName === "f")!.text).toContain("_xlfn.FLOOR.MATH(");
    expect(Number(xml.children.find(node => node.localName === "v")!.text)).toBe(expected);
    const value = { kind: "number", value: expected };
    expect(saved.sheets[0]!.cells.find(cell => cell.row === index + 1 && cell.column === 1))
      .toMatchObject({ formula: formulas[index]!.formula, value, cachedResult: value, formulaDirty: false });
  }
});
