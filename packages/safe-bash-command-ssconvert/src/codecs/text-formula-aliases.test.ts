import { readFile } from "node:fs/promises";
import { gunzipSync } from "node:zlib";
import { expect, it } from "vitest";
import { parseXml } from "@poe-code/safe-fs/xml";
import { createEngine, defaultSsconvertLimits } from "../engine.js";
import type { CapabilityContext } from "../contracts.js";
import { nativeOpenFormula } from "./formula-semantics.js";
import { recalculateWorkbook } from "../formulas/evaluator.js";
import { writeSylk } from "./sylk.js";

const context: CapabilityContext = { signal: new AbortController().signal, own() {},
  environment: { env: {}, locale: "C", timezone: "UTC" }, limits: defaultSsconvertLimits };
const position = { sheet: "Sheet1", row: 0, column: 0 };
const formulas = ["IF(A1>0,7,9)", "DATE(2024,2,29)", "COUNT(A1:B1)", "IFERROR(1/0,13)", "SUM(A1:B1)", "C1+1"];

// Gnumeric 1.12.56 independently recalculates the synthetic XLSX and name-only
// repaired XML/SYLK to these values; stale XLSX caches must not be acceptance.
const values = [1, 7, 45351, 2, 13, 8, 45352];

it("repairs only supported function-name tokens, including nested mixed-case calls", () => {
  const source = '= excel.If ( A1>0, EXCEL.DATE(2024,2,29), eXcEl.IfErRoR(EXCEL.COUNT(A1:B1)/0,13) ) + EXCEL.Custom("EXCEL.IF(1)")';
  expect(nativeOpenFormula(source, position, context))
    .toBe('= IF ( A1>0, DATE(2024,2,29), IFERROR(COUNT(A1:B1)/0,13) ) + EXCEL.Custom("EXCEL.IF(1)")');
});

it.each([
  '=SUM(EXCEL.CUSTOM(1),ORG.OPENOFFICE.STYLE("EXCEL.DATE"))',
  '=IF(A1>0,7,9)', '=EXCEL.IF', '=EXCEL.IF.Custom(1)',
  '="EXCEL.IF(1,2,3)"', "='EXCEL.IF'!A1"
])("preserves native formulas, extension names and quoted text: %s", source => {
  expect(nativeOpenFormula(source, position, context)).toBe(source);
});

it("maps aliases after converting OpenFormula syntax", () => {
  expect(nativeOpenFormula('of:=EXCEL.IF([.A1]>0;EXCEL.COUNT([.A1:.B1]);13)', position, context))
    .toBe('=IF(A1>0,COUNT(A1:B1),13)');
});

it("keeps SYLK strings, custom functions, caches and existing lowercase aliases", async () => {
  const bytes = await writeSylk({ sheets: [{ id: "s", name: "S", cells: [{ row: 0, column: 0,
    value: { kind: "number", value: 99 }, formula: '=EXCEL.IF(1,SUM(1,2),EXCEL.Custom("EXCEL.IF"))' }] }] }, [], context);
  expect(new TextDecoder().decode(bytes)).toContain(';K99;EIF(1,sum(1,2),EXCEL.CUSTOM("EXCEL.IF"))\r\n');
});

it("retains cancellation and formula budgets while rewriting aliases", () => {
  const source = '=EXCEL.IF(A1>0,7,9)';
  expect(() => nativeOpenFormula(source, position, { ...context, signal: AbortSignal.abort() })).toThrow();
  for (const limits of [{ formulaDepth: 1 }, { workbookTextBytes: 5 }, { workbookNodes: 1 }]) {
    expect(() => nativeOpenFormula(source, position, { ...context, limits: { ...context.limits, ...limits } }))
      .toThrow('limit');
  }
});

it.each([
  ["Gnumeric_XmlIO:sax:0", "xml"], ["Gnumeric_XmlIO:sax", "gnumeric"], ["Gnumeric_sylk:sylk", "slk"]
])("exports XLSX, CSV and native formulas using native names in %s", async (exportType, extension) => {
  const engine = createEngine();
  try {
    for (const input of [
      { kind: "stream" as const, filename: "input.xlsx", source: [await readFile(new URL("../fixtures/text-formula-aliases.xlsx", import.meta.url))] },
      { kind: "stream" as const, filename: "input.csv", source: [new TextEncoder().encode(["1", ...formulas.map(formula => `"=${formula}"`)].join(",") + "\n")] },
      { kind: "stream" as const, filename: "input.xml", source: [new TextEncoder().encode('<Workbook xmlns="http://www.gnumeric.org/v10.dtd"><Sheets><Sheet><Name>Sheet1</Name><Cells><Cell Row="0" Col="0" ValueType="40">1</Cell>' + formulas.map((formula, index) => `<Cell Row="0" Col="${index + 1}">=${formula}</Cell>`).join("") + '</Cells></Sheet></Sheets></Workbook>')] }
    ]) {
      const output: Uint8Array[] = [];
      await engine.convert({ input, exportType, recalc: true,
        destination: { kind: "stream", sink: { async write(bytes) { output.push(bytes); } } }
      }, { signal: context.signal });
      const bytes = Buffer.concat(output);
      const text = (extension === "gnumeric" ? gunzipSync(bytes) : bytes).toString();
      if (extension === "slk") {
        expect(text.split("\r\n").filter(line => line.startsWith("C;")).map(line => line.split(";E")[1]?.toUpperCase()))
          .toEqual([undefined, "IF(RC[-1]>0,7,9)", "DATE(2024,2,29)", "COUNT(RC[-3]:RC[-2])", "IFERROR(1/0,13)", "SUM(RC[-5]:RC[-4])", "RC[-4]+1"]);
      } else {
        const cells = parseXml(text).children.find(node => node.localName === "Sheets")!.children[0]!.children.find(node => node.localName === "Cells")!.children;
        expect(cells.map(cell => cell.text?.toUpperCase())).toEqual(["1", ...formulas.map(formula => "=" + formula)]);
      }
      const reopened = await engine.readWorkbook({ kind: "stream", filename: `output.${extension}`, source: [bytes] }, {}, { signal: context.signal });
      const calculated = recalculateWorkbook(reopened, context, true);
      expect(calculated.sheets[0]!.cells.map(cell => cell.value)).toEqual(values.map(value => ({ kind: "number", value })));
      expect(reopened.sheets[0]!.cells.filter(cell => cell.formula)).toHaveLength(6);
    }
  } finally { await engine.dispose(); }
});
