import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel reference: IronCalc cbb40012, calc_tests/TEXT/TEXT.xlsx, DATES!G2:G26.
it("saves invalid TEXT formats as VALUE errors without losing dependent results, inputs or formulas", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/text-invalid-date-format.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const original = structuredClone(book);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(4);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  expect(book).toEqual(original);
  const saved = read(bytes).Sheets[book.sheets[0]!.name]!;
  expect(saved.C1).toMatchObject({ t: "e", v: 15, w: "#VALUE!", f: "TEXT(A1,B1)" });
  expect(saved.D1).toMatchObject({ t: "s", v: "Invalid format", f: 'IFERROR(C1,"Invalid format")' });
  expect(saved.C2).toMatchObject({ t: "s", v: "2024-01-01", f: "TEXT(A2,B2)" });
  expect(saved.C3).toMatchObject({ t: "s", v: "1,234.50", f: "TEXT(A3,B3)" });

  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const xmlCells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [address, type, value] of [
    ["C1", "e", "#VALUE!"], ["D1", "str", "Invalid format"],
    ["C2", "str", "2024-01-01"], ["C3", "str", "1,234.50"]
  ]) {
    const xml = xmlCells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(xml.attributes.find(attribute => attribute.localName === "t")?.value).toBe(type);
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(value);
  }
  const reloaded = await readXlsx(bytes, context);
  for (const cell of book.sheets[0]!.cells) {
    const restored = reloaded.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)!;
    if (cell.formula) expect(restored.formula).toBe(cell.formula);
    else expect(restored.value).toEqual(cell.value);
  }
  expect(reloaded.sheets[0]!.cells.find(cell => cell.row === 0 && cell.column === 2)?.value)
    .toEqual({ kind: "error", value: "#VALUE!" });
  expect(recalculateWorkbook(reloaded, context, true).sheets[0]!.cells.map(cell => cell.value))
    .toEqual(reloaded.sheets[0]!.cells.map(cell => cell.value));
});
