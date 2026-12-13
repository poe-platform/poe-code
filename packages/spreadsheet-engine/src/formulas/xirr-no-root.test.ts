import { readFile } from "node:fs/promises";
import { expect, it } from "vitest";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  signal: new AbortController().signal, own() {}, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};

// Excel: https://support.microsoft.com/en-us/office/xirr-function-de1242ec-6477-445b-b11b-a303ad9adc9d
// Solver failure is NUM in Excel; recorded Gnumeric 1.12.56 results are VALUE.
it.each([
  ['XIRR({-100;110},{45000;45000})', "#NUM!", "#VALUE!"],
  ['XIRR({-100;50;-100},{45000;45365;45730})', "#NUM!", "#VALUE!"],
  ['XIRR({100;-50;100},{45000;45365;45730})', "#NUM!", "#VALUE!"],
  ['XIRR({-100;110},{45000;45365})', .1, .1],
  ['XIRR({-100;99},{45000;45365})', -.01, -.01],
  ['XIRR({100;110},{45000;45365})', "#NUM!", "#NUM!"],
  ['XIRR({-100;-110},{45000;45365})', "#NUM!", "#NUM!"],
  ['XIRR({-100;"invalid"},{45000;45365})', "#VALUE!", "#VALUE!"],
  ['XIRR({-100;110},{45000;"invalid date"})', "#VALUE!", "#VALUE!"],
  ['XIRR({-100;110},{45001;45000})', "#VALUE!", "#VALUE!"],
  ['XIRR({-100;110},{45000})', "#VALUE!", "#VALUE!"],
  ['XIRR({-100;110},{-1;364})', "#NUM!", "#NUM!"],
  ['XIRR({-100;TRUE},{45000;45365})', "#VALUE!", "#VALUE!"],
  ['XIRR({-100;110},{45000;45365},"invalid")', "#VALUE!", "#VALUE!"],
  ['XIRR({-100;#DIV/0!},{45000;45365})', "#DIV/0!", "#DIV/0!"],
  ['XIRR({-100;110},{45000;#N/A})', "#N/A", "#N/A"],
  ['XIRR({-100;110},{45000;45365},#REF!)', "#REF!", "#REF!"],
] as const)("preserves Excel and Gnumeric errors for %s", (source, excel, native) => {
  for (const [grammar, expected] of [[excelGrammar, excel], [gnumericGrammar, native]] as const) {
    const position = { sheet: "s", row: 0, column: 0 };
    const parsed = parseExpression("=" + source, { grammar, position });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const formula = serializeExpression(parsed.document, gnumericGrammar, false);
    const reloaded = parseExpression(formula, { position });
    if (!reloaded.ok) throw new Error("Invalid internal formula");
    expect(serializeExpression(reloaded.document, grammar, false)).toBe("=" + source);
    const book = recalculateWorkbook({ sheets: [{ id: "s", name: "XIRR", cells: [
      { ...position, formula, value: { kind: "blank" } }
    ] }] }, context, true);
    expect(book.sheets[0]!.cells[0]!.value).toEqual(typeof expected === "number"
      ? { kind: "number", value: expect.closeTo(expected, 10) }
      : { kind: "error", value: expected });
  }
});

it("recalculates and saves the seven-case Excel workbook with uncached XIRR formulas", async () => {
  const input = await readFile(new URL("./fixtures/xirr-no-root.xlsx", import.meta.url));
  const book = await readXlsx(input, context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value)).toEqual(
    Array.from({ length: 7 }, () => ({ kind: "blank" }))
  );
  const result = recalculateWorkbook(book, context, true);
  expect(result.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value)).toEqual([
    { kind: "error", value: "#NUM!" },
    { kind: "error", value: "#NUM!" },
    { kind: "error", value: "#NUM!" },
    { kind: "number", value: expect.closeTo(.1, 10) },
    { kind: "number", value: expect.closeTo(-.01, 10) },
    { kind: "error", value: "#NUM!" },
    { kind: "error", value: "#NUM!" }
  ]);
  const bytes = await createXlsxWriter("2008")(result, [], context);
  const saved = read(bytes, { type: "array", cellFormula: true }).Sheets.XIRR!;
  for (const [index, expected] of ["#NUM!", "#NUM!", "#NUM!", .1, -.01, "#NUM!", "#NUM!"].entries()) {
    const row = index + 2;
    const last = row === 3 || row === 4 ? ["D", "G"] : ["C", "F"];
    const cell = saved[`H${row}`]!;
    expect(cell.f).toBe(`XIRR(B${row}:${last[0]}${row},E${row}:${last[1]}${row})`);
    if (typeof expected === "number") {
      expect(cell.t).toBe("n");
      expect(cell.v).toBeCloseTo(expected, 10);
    } else expect(cell).toMatchObject({ t: "e", w: expected });
  }
});

it("preserves explicitly Gnumeric XIRR when saving Excel formulas", () => {
  const position = { sheet: "s", row: 0, column: 0 };
  const parsed = parseExpression("=XIRR({-100;110},{45000;45000})", { position });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const exported = serializeExpression(parsed.document, excelGrammar, false);
  expect(exported).toBe("=_xlfngnumeric.XIRR({-100;110},{45000;45000})");
  const reloaded = parseExpression(exported, { grammar: excelGrammar, position });
  if (!reloaded.ok) throw new Error("Invalid exported formula");
  const formula = serializeExpression(reloaded.document, gnumericGrammar, false);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Native", cells: [
    { ...position, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells[0]!.value).toEqual({ kind: "error", value: "#VALUE!" });
});
