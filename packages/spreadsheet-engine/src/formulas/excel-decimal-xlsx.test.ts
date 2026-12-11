import { readFile } from "node:fs/promises";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

it("recalculates Excel DECIMAL without changing live formulas or typed inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/excel-decimal.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(5);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = (await readXlsx(bytes, context)).sheets[0]!;
  for (const original of book.sheets[0]!.cells) {
    const cell = saved.cells.find(cell => cell.row === original.row && cell.column === original.column)!;
    if (original.formula) {
      expect(cell.formula).toBe(original.formula);
      expect(cell.cachedResult).toEqual(cell.value);
      expect(cell.formulaDirty).toBe(false);
    } else expect(cell.value).toEqual(original.value);
  }
  expect(saved.cells.find(cell => cell.row === 3 && cell.column === 0)?.value ?? { kind: "blank" }).toEqual({ kind: "blank" });

  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [index, expected] of [2, 2, 0, "#NUM!", 2].entries()) {
    const row = index + 2;
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `C${row}`))!;
    expect(xml.children.find(node => node.localName === "f")!.text).toBe(`_xlfn.DECIMAL(A${row},B${row})`);
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(String(expected));
    expect(saved.cells.find(cell => cell.row === row - 1 && cell.column === 2)!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  }
});
