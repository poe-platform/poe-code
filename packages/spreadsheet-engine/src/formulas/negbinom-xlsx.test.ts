import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import { defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { recalculateWorkbook } from "./evaluator.js";

it("saves truncated NEGBINOM.DIST results while preserving live formulas and typed XLSX inputs", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/negbinom.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(10);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const before = read(input, { sheetStubs: true }).Sheets[book.sheets[0]!.name]!;
  const after = read(bytes).Sheets[book.sheets[0]!.name]!;
  const expected = [0.028, 0.019287109375, 0.019287109375, 0.018, 0.013427734375, 0.018, 0.01, "#NUM!", "#VALUE!", "#DIV/0!"];
  const saved = (await readXlsx(bytes, context)).sheets[0]!;
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [index, value] of expected.entries()) {
    const row = index + 1;
    for (const column of ["A", "B", "C", "D"]) {
      expect(after[`${column}${row}`]).toMatchObject({
        t: before[`${column}${row}`]!.t, v: before[`${column}${row}`]!.v
      });
    }
    expect(after[`E${row}`]!.f).toBe(before[`E${row}`]!.f);
    const xml = cells.find(cell => cell.attributes.some(attribute => attribute.localName === "r" && attribute.value === `E${row}`))!;
    expect(xml.children.find(node => node.localName === "f")!.text).toBe(`_xlfn.NEGBINOM.DIST(A${row},B${row},C${row},D${row})`);
    const result = typeof value === "number"
      ? { kind: "number", value: expect.closeTo(value, 13) }
      : { kind: "error", value };
    expect(saved.cells.find(cell => cell.row === index && cell.column === 4))
      .toMatchObject({ formula: formulas[index]!.formula, value: result, cachedResult: result, formulaDirty: false });
  }
});
