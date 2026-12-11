import { read, utils, write } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
import type { CapabilityContext } from "../contracts.js";
import { defaultSsconvertLimits } from "../engine.js";
import { excelGrammar, gnumericGrammar } from "./conventions.js";
import { recalculateWorkbook } from "./evaluator.js";
import { parseExpression } from "./parser.js";
import { serializeExpression } from "./serialization.js";

const context: CapabilityContext = {
  own() {}, signal: new AbortController().signal, limits: defaultSsconvertLimits,
  environment: { env: {}, locale: "C", timezone: "UTC" }
};
// IronCalc cbb40012a4e3a69a989058ce0e24e17438668522,
// xlsx/tests/calc_tests/STATISTICAL/T_DIST.xlsx, rows 44, 45 and 51.
const cases = [
  ["_xlfn.T.DIST(1,10,A1)", "#VALUE!"],
  ["_xlfn.T.DIST(1,10,A2)", "#VALUE!"],
  ["_xlfn.T.DIST(1,,TRUE)", "#NUM!"],
  ["_xlfn.T.DIST(1,10)", "#N/A"],
  ["_xlfn.T.DIST(1,10,TRUE)", 0.8295534338489701],
  ["_xlfn.T.DIST(1,10,FALSE)", 0.23036198922913867]
] as const;
const inputs = [
  { row: 0, column: 0, value: { kind: "string" as const, value: "abc" } },
  { row: 1, column: 0, value: { kind: "string" as const, value: '"TRUE"' } }
];

it.each(cases)("evaluates T.DIST argument boundaries: %s", (source, expected) => {
  const parsed = parseExpression(source, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 1 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  const formula = serializeExpression(parsed.document, gnumericGrammar, false);
  const book = recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    ...inputs, { row: 0, column: 1, formula, value: { kind: "blank" } }
  ] }] }, context, true);
  expect(book.sheets[0]!.cells.find(cell => cell.column === 1)!.value).toEqual(
    typeof expected === "number" ? { kind: "number", value: expect.closeTo(expected, 12) }
      : { kind: "error", value: expected }
  );
});

it.each(["2006", "2008"] as const)("preserves T.DIST formulas, typed results and constants through XLSX (%s)", async version => {
  const sheet = utils.aoa_to_sheet([["abc"], ['"TRUE"'], [true], [10]]);
  cases.forEach(([formula], row) => { sheet[`B${row + 1}`] = { t: "n", f: formula }; });
  sheet["!ref"] = `A1:B${cases.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  const book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  for (const cell of book.sheets[0]!.cells.filter(cell => cell.formula)) expect(cell.value).toEqual({ kind: "blank" });
  const bytes = await createXlsxWriter(version)(recalculateWorkbook(book, context, true), [], context);
  const output = read(bytes, { xlfn: true }).Sheets.Checks!;
  cases.forEach(([formula, expected], row) => {
    expect(output[`B${row + 1}`]).toMatchObject({ f: formula, ...(
      typeof expected === "number" ? { t: "n", v: expect.closeTo(expected, 12) }
        : { t: "e", v: expected === "#NUM!" ? 36 : expected === "#N/A" ? 42 : 15 }
    ) });
  });
  for (let row = 1; row <= 4; row++) expect(output[`A${row}`]).toMatchObject({ t: sheet[`A${row}`]!.t, v: sheet[`A${row}`]!.v });
});
