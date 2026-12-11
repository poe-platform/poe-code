import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves blank-header database formulas, their caches, and unrelated cells", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const book = await readXlsx(await readFile(new URL("./fixtures/database-calculated.xlsx", import.meta.url)), context);
  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [address, formula, value] of [
    ["D2", '"East"', "East"],
    ["F2", "DCOUNT(A1:B3,2,D1:D2)", "0"],
    ["F3", "DCOUNTA(A1:B3,2,D1:D2)", "0"],
    ["F4", "DGET(A1:B3,2,D1:D2)", "#VALUE!"],
    ["F5", "DPRODUCT(A1:B3,2,D1:D2)", "0"]
  ]) {
    const cell = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(cell.children.find(node => node.localName === "f")!.text).toBe(formula);
    expect(cell.children.find(node => node.localName === "v")!.text).toBe(value);
  }
  const saved = await readXlsx(bytes, context);
  for (const cell of book.sheets[0]!.cells.filter(cell => !cell.formula)) {
    expect(saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)?.value).toEqual(cell.value);
  }
});
