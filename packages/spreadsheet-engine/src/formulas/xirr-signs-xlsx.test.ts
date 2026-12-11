import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { readZipArchiveEntries } from "@poe-code/office-package/zip-sync";
import { parseXml } from "@poe-code/safe-fs/xml";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { recalculateWorkbook } from "./evaluator.js";

// Excel oracle: IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/FINANCIAL/XNPV.xlsx, Sheet1!Q6:R6.
it("saves NUM for one-sign XIRR while preserving XNPV, mixed-sign roots, and input types", async () => {
  const context: CapabilityContext = {
    signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
    environment: { env: {}, locale: "C", timezone: "UTC" }
  };
  const input = await readFile(new URL("./fixtures/xirr-signs.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(4);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });

  const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const worksheet = parseXml(new TextDecoder().decode(readZipArchiveEntries(bytes).get("xl/worksheets/sheet1.xml")));
  const cells = worksheet.children.find(node => node.localName === "sheetData")!.children.flatMap(row => row.children);
  for (const [address, formula, expected] of [
    ["Q2", "XNPV(O2,A2:F2,H2:M2)", 34.48512673025214],
    ["R2", "XIRR(A2:F2,H2:M2)", "#NUM!"],
    ["Q4", "XNPV(0.1,A4:B4,H4:I4)", 0],
    ["R4", "XIRR(A4:B4,H4:I4)", 0.1],
  ] as const) {
    const cell = cells.find(node => node.attributes.some(attribute => attribute.localName === "r" && attribute.value === address))!;
    expect(cell.children.find(node => node.localName === "f")!.text).toBe(formula);
    const cache = cell.children.find(node => node.localName === "v")!.text;
    if (typeof expected === "number") expect(Number(cache)).toBeCloseTo(expected, 10);
    else {
      expect(cache).toBe(expected);
      expect(cell.attributes).toContainEqual(expect.objectContaining({ localName: "t", value: "e" }));
    }
  }

  const saved = await readXlsx(bytes, context);
  for (const cell of book.sheets[0]!.cells.filter(cell => !cell.formula)) {
    expect(saved.sheets[0]!.cells.find(other => other.row === cell.row && other.column === cell.column)?.value).toEqual(cell.value);
  }
});
