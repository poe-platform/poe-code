import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel MINIFS documentation, Example 6: no cells match the criteria, result 0.
it("preserves imported MINIFS/MAXIFS formulas and saves zero caches for empty results", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const book = await readXlsx(await readFile(new URL("./fixtures/minmax-empty.xlsx", import.meta.url)), context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(6);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = await readXlsx(bytes, context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [address, row, column, expected] of [
    ["D2", 1, 3, 0], ["E2", 1, 4, 0], ["D3", 2, 3, 5],
    ["E3", 2, 4, 7], ["D4", 3, 3, 0], ["E4", 3, 4, 0]
  ] as const) {
    const formula = formulas.find(cell => cell.row === row && cell.column === column)!.formula;
    const value = { kind: "number", value: expected };
    expect(saved.sheets[0]!.cells.find(cell => cell.row === row && cell.column === column))
      .toMatchObject({ formula, value, cachedResult: value, formulaDirty: false });
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(xml.attributes.find(attribute => attribute.localName === "t")?.value).not.toBe("e");
    expect(xml.children.find(node => node.localName === "f")!.text).toContain(column === 3 ? "MINIFS(" : "MAXIFS(");
    expect(xml.children.find(node => node.localName === "v")!.text).toBe(String(expected));
  }
});
