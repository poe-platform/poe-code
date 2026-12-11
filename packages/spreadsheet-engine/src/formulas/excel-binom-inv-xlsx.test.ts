import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates fractional BINOM.INV trials while preserving XLSX formulas and input types", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/excel-binom-inv.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(10);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = (await readXlsx(bytes, context)).sheets[0]!;
  for (const original of book.sheets[0]!.cells.filter(cell => !cell.formula)) {
    expect(saved.cells.find(cell => cell.row === original.row && cell.column === original.column)?.value).toEqual(original.value);
  }
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const originalWorksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(input).get("xl/worksheets/sheet1.xml")));
  const originalCells = originalWorksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [row, expected] of [8, 8, 8, 8, 8, 1, "#NUM!", "#VALUE!", "#DIV/0!", 0].entries()) {
    const value = { kind: typeof expected === "number" ? "number" : "error", value: expected };
    expect(saved.cells.find(cell => cell.row === row && cell.column === 1))
      .toMatchObject({ formula: formulas[row]!.formula, value, cachedResult: value, formulaDirty: false });
    const address = `B${row + 1}`;
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    const original = originalCells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(xml.children.find(node => node.localName === "f")!.text).toBe(original.children.find(node => node.localName === "f")!.text);
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(String(expected));
    expect(xml.attributes.find(attribute => attribute.localName === "t")?.value === "e").toBe(typeof expected !== "number");
  }
});
