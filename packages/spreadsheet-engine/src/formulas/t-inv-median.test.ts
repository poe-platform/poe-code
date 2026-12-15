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

// Python Decimal, precision 85: sin/cos Taylor sums through degree 119/118,
// using pi = 3.141592653589793238462643383279502884197169399375105820974944592307816406286208998628.
// Columns: n, tan(pi * 2^-n), tan(pi * 2^(-n-1)). No native oracle runs in tests.
const cases = [
  [4, 0.198912367379658, 0.09849140335716425],
  [20, 2.9960562263481075e-6, 1.498028113170692e-6],
  [32, 7.314590396335798e-10, 3.657295198167899e-10],
  [40, 2.857261873568671e-12, 1.4286309367843356e-12],
  [48, 1.1161179193627622e-14, 5.580589596813811e-15],
  [52, 6.975736996017264e-16, 3.487868498008632e-16],
  [53, 3.487868498008632e-16, 1.743934249004316e-16]
] as const;

function calculate(source: string) {
  const parsed = parseExpression(`=${source}`, { grammar: excelGrammar, position: { sheet: "s", row: 0, column: 0 } });
  if (!parsed.ok) throw new Error("Invalid test formula");
  return recalculateWorkbook({ sheets: [{ id: "s", name: "Checks", cells: [
    { row: 0, column: 0, formula: serializeExpression(parsed.document, gnumericGrammar, false), value: { kind: "blank" } }
  ] }] }, context, true).sheets[0]!.cells[0]!.value;
}

it.each(cases)("retains relative inverse-t precision at median offsets 2^-%i", (n, one, two) => {
  for (const [source, expected] of [
    [`_xlfn.T.INV(0.5+2^(-${n}),1)`, one],
    [`_xlfn.T.INV(0.5-2^(-${n}),1)`, -one],
    [`_xlfn.T.INV.2T(1-2^(-${n}),1)`, two],
    [`TINV(1-2^(-${n}),1.9)`, two],
    [`_xlfngnumeric.R.QT(0.5+2^(-${n}),1,FALSE)`, -one],
    [`_xlfngnumeric.R.QT(0.5-2^(-${n}),1,FALSE)`, one]
  ] as const) {
    const result = calculate(source);
    expect(result.kind, source).toBe("number");
    if (result.kind === "number") expect(result.value / expected, source).toBeCloseTo(1, 12);
  }
});

// The same Decimal oracle, using exp(Decimal.from_float(x)) for the exact log input.
it.each([
  [-0.7556471805599453, -0.09545810946664614],
  [-0.6306471805599453, 0.10165566959030911],
  [-0.6931481342342617, -1.4980273988190232e-6],
  [-0.6931462268856289, 1.4980288275228152e-6],
  [-0.6931471805599488, -5.5441620946452494e-15],
  [-0.6931471805599417, 5.617017098982373e-15],
  [-0.6931471805599454, -1.3796592273187984e-16],
  [-0.6931471805599452, 2.1082092706898336e-16]
])("retains log-input precision at %s", (x, expected) => {
  for (const lower of [true, false]) {
    const result = calculate(`_xlfngnumeric.R.QT(${x},1,${lower},TRUE)`);
    expect(result.kind).toBe("number");
    if (result.kind === "number") expect(result.value / (lower ? expected : -expected)).toBeCloseTo(1, 12);
  }
});

it("keeps exact medians zero in both helper tails and probability modes", () => {
  for (const lower of [true, false]) for (const log of [true, false]) {
    expect(calculate(`_xlfngnumeric.R.QT(${log ? -Math.LN2 : 0.5},1,${lower},${log})`))
      .toEqual({ kind: "number", value: 0 });
  }
});

it("recalculates cache-free median XLSX formulas and normalized dependents twice", async () => {
  const rows = [...cases, [0, 0, 0] as const];
  const sheet = utils.aoa_to_sheet([]);
  rows.forEach(([n], row) => {
    const offset = n === 0 ? "0" : `2^(-${n})`, r = row + 1;
    const formulas = [
      `_xlfn.T.INV.2T(1-${offset},1)`, `_xlfn.T.INV(0.5+${offset},1)`,
      `TINV(1-${offset},1)`, `_xlfn.T.INV(0.5-${offset},1)`,
      `A${r}*2^${n}`, `B${r}*2^${n}`, `C${r}*2^${n}`, `D${r}*2^${n}`
    ];
    formulas.forEach((f, column) => { sheet[utils.encode_cell({ r: row, c: column })] = { t: "n", f }; });
  });
  sheet["!ref"] = `A1:H${rows.length}`;
  const source = utils.book_new();
  utils.book_append_sheet(source, sheet, "Checks");
  let book = await readXlsx(write(source, { type: "buffer", bookType: "xlsx" }), context);
  expect(book.sheets[0]!.cells.filter(cell => cell.formula).map(cell => cell.value))
    .toEqual(Array.from({ length: rows.length * 8 }, () => ({ kind: "blank" })));
  for (let pass = 0; pass < 2; pass++) {
    const before = structuredClone(book);
    const bytes = await createXlsxWriter("2008")(recalculateWorkbook(book, context, true), [], context);
    expect(book).toEqual(before);
    const saved = read(bytes, { xlfn: true }).Sheets.Checks!;
    rows.forEach(([n, one, two], row) => {
      const expected = [two, one, two, -one, two * 2 ** n, one * 2 ** n, two * 2 ** n, -one * 2 ** n];
      expected.forEach((value, column) => {
        const address = utils.encode_cell({ r: row, c: column });
        expect(saved[address]).toMatchObject({ t: "n", f: sheet[address]!.f!.replace("TINV(", "_xlfn.T.INV.2T(") });
        if (value === 0) expect(saved[address]!.v).toBe(0);
        else expect((saved[address]!.v as number) / value, address).toBeCloseTo(1, 12);
      });
    });
    book = await readXlsx(bytes, context);
  }
});
