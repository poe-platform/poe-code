import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar, odfGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

it.each(["DAYS", "days", "_xlfn.DAYS", "_xlfn.days", "_xlfngnumeric.DAYS"])(
  "exports %s using the Excel DAYS name", name => {
    const parsed = parseExpression(`=${name}(A2,B2)`, {
      grammar: excelGrammar, position: { sheet: "Days", row: 1, column: 2 }
    });
    if (!parsed.ok) throw new Error("Invalid test formula");
    expect(serializeExpression(parsed.document, excelGrammar, false)).toBe("=_xlfn.DAYS(A2,B2)");
    expect(serializeExpression(parsed.document, gnumericGrammar, false)).toBe("=DAYS(A2,B2)");
    expect(serializeExpression(parsed.document, odfGrammar, false)).toBe("of:=DAYS([.A2];[.B2])");
  }
);

it("retains other Gnumeric extension namespaces", () => {
  const parsed = parseExpression("=_xlfngnumeric.DATE2UNIX(A2)", {
    grammar: excelGrammar, position: { sheet: "Days", row: 1, column: 2 }
  });
  if (!parsed.ok) throw new Error("Invalid test formula");
  expect(serializeExpression(parsed.document, excelGrammar, false)).toBe("=_xlfngnumeric.DATE2UNIX(A2)");
});

it("recalculates uncached XLSX DAYS and preserves its live Excel formula and cache on a fresh import", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/days.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  expect(book.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 2))
    .toMatchObject({ formula: "=days(A2,B2)", value: { kind: "blank" } });
  const calculated = recalculateWorkbook(book, context, true);
  const bytes = await createXlsxWriter("2008")(calculated, [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === "C2"))!;
  expect(xml.children.find(node => node.localName === "f")!.text).toBe("_xlfn.DAYS(A2,B2)");
  expect(xml.children.find(node => node.localName === "v")!.text).toBe("3");

  const saved = await readXlsx(bytes, { ...context, signal: new AbortController().signal });
  expect(saved.sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 2))
    .toMatchObject({ formula: "=days(A2,B2)", value: { kind: "number", value: 3 },
      cachedResult: { kind: "number", value: 3 }, formulaDirty: false });
  for (const cell of book.sheets[0]!.cells.filter(cell => !cell.formula)) {
    expect(saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)?.value).toEqual(cell.value);
  }
  const edited = { ...saved, sheets: saved.sheets.map(sheet => ({ ...sheet, cells: sheet.cells.map(cell =>
    cell.row === 1 && cell.column === 0 ? { ...cell, value: { kind: "number" as const, value: 10 } } : cell) })) };
  expect(recalculateWorkbook(edited, context, true).sheets[0]!.cells.find(cell => cell.row === 1 && cell.column === 2)?.value)
    .toEqual({ kind: "number", value: 4 });
});
