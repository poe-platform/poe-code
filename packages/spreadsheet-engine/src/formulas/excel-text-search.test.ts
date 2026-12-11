import { readFile } from "node:fs/promises";
import { read } from "@e965/xlsx";
import { createXlsxWriter, readXlsx } from "@poe-code/xlsx-ast";
import { expect, it } from "vitest";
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

// Desktop Excel reference: IronCalc PR #1881, FIND_SEARCH_issue_1881.xlsx at
// cbb40012a4e3a69a989058ce0e24e17438668522 (Apache-2.0). Fixtures have no formula caches.
const cases = [
  ['FIND("","")', 1, "#VALUE!"],
  ['FIND("","abc",4)', 4, "#VALUE!"],
  ['FIND("",TRUE,5)', 5, "#VALUE!"],
  ['FIND("","日本",3)', 3, "#VALUE!"],
  ['FIND("","abc",5)', "#VALUE!", "#VALUE!"],
  ['FIND("b","abc",2)', 2, 2],
  ['FIND("","abc",0)', "#VALUE!", "#VALUE!"],
  ['SEARCH("","")', "#VALUE!", 1],
  ['SEARCH("","abc",4)', "#VALUE!", 4],
  ['SEARCH("","abc",3)', 3, 3],
  ['SEARCH("","日本",3)', "#VALUE!", 3],
  ['SEARCH("B","abc",2)', 2, 2],
  ['SEARCH("","abc",0)', "#VALUE!", "#VALUE!"]
] as const;

it.each(cases)("preserves Excel and native boundaries for %s", (formula, excel, native) => {
  for (const [grammar, expected] of [[excelGrammar, excel], [gnumericGrammar, native]] as const) {
    const position = { sheet: "s", row: 0, column: 0 };
    const parsed = parseExpression("=" + formula, { grammar, position });
    if (!parsed.ok) throw new Error("Invalid test formula");
    const internal = serializeExpression(parsed.document, gnumericGrammar, false);
    const reloaded = parseExpression(internal, { position });
    if (!reloaded.ok) throw new Error("Invalid internal formula");
    expect(serializeExpression(reloaded.document, grammar, false)).toBe("=" + formula);
    const book = { sheets: [{ id: "s", name: "Checks", cells: [{ ...position,
      formula: internal, value: { kind: "blank" as const }
    }] }] };
    expect(recalculateWorkbook(book, context, true).sheets[0]!.cells[0]!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  }
});

it.each([
  ["excel-find-empty.xlsx", cases.slice(0, 7)],
  ["excel-search-empty.xlsx", cases.slice(7)]
] as const)("round-trips exact Excel caches and live formulas from %s", async (fixture, checks) => {
  const input = await readFile(new URL("./fixtures/" + fixture, import.meta.url));
  let book = await readXlsx(input, context);
  const formulas = book.sheets[0]!.cells.filter(cell => cell.formula);
  expect(formulas).toHaveLength(checks.length);
  for (const cell of formulas) expect(cell.value).toEqual({ kind: "blank" });
  for (let pass = 0; pass < 2; pass++) {
    const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    const saved = read(output).Sheets[book.sheets[0]!.name]!;
    for (const [row, [f, value]] of checks.entries()) {
      expect(saved[`C${row + 1}`]).toMatchObject({ f,
        t: typeof value === "number" ? "n" : "e", v: typeof value === "number" ? value : 15
      });
    }
    expect(saved.A1).toMatchObject({ t: "b", v: true });
    book = await readXlsx(output, context);
  }
});

it("preserves native search semantics when exported to XLSX and recalculated", async () => {
  const book = { sheets: [{ id: "s", name: "Checks", cells: cases.map(([formula], row) => ({
    row, column: 0, formula: "=" + formula, value: { kind: "blank" as const }
  })) }] };
  const output = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
  const saved = read(output).Sheets.Checks!;
  const reloaded = recalculateWorkbook(await readXlsx(output, context), context, true);
  for (const [row, [formula, , expected]] of cases.entries()) {
    expect(saved[`A${row + 1}`]).toMatchObject({ f: "_xlfngnumeric." + formula,
      t: typeof expected === "number" ? "n" : "e", v: typeof expected === "number" ? expected : 15
    });
    expect(reloaded.sheets[0]!.cells.find(cell => cell.row === row)!.value).toEqual({
      kind: typeof expected === "number" ? "number" : "error", value: expected
    });
  }
});
