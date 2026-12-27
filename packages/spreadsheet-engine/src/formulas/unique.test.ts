import { expect, it } from "vitest";
import type { CellValue } from "@poe-code/spreadsheet-ast";
import { lookupFunctions } from "./functions/lookup.js";
import type { FunctionHost, Matrix } from "./functions/types.js";

const n = (value: number): CellValue => ({ kind: "number", value });
const s = (value: string): CellValue => ({ kind: "string", value });
const e = (value: string): CellValue => ({ kind: "error", value });
const b = (value: boolean): CellValue => ({ kind: "boolean", value });
const blank: CellValue = { kind: "blank" };

function unique(rows: CellValue[][], byColumn = false, once = false, work = 100000, cells = 10000, locale = "C") {
  const matrix: Matrix = { kind: "matrix", rows };
  const host: FunctionHost = {
    book: { sheets: [] }, position: { sheet: "s", row: 0, column: 0 }, array: true,
    context: { own() {}, signal: new AbortController().signal, environment: { env: {}, locale, timezone: "UTC" },
      limits: { inputBytes: 100000, outputBytes: 100000, cells, sheets: 1, operations: 100, workbookWork: work } },
    matrix: () => matrix,
    scalar(value) {
      if (value.kind === "matrix" || value.kind === "range" || value.kind === "set") throw new Error("Unexpected array");
      return value;
    },
    tick() { if (--work < 0) throw new Error("work limit"); },
    evaluate() { throw new Error("Unexpected evaluation"); },
    storedRangeValues() { throw new Error("Unexpected reference"); },
    cell: () => undefined, fetchCell() { throw new Error("Unexpected fetch"); },
    read: () => blank, indirect: () => e("#REF!")
  };
  return lookupFunctions.UNIQUE!([matrix, b(byColumn), b(once)], host);
}

it("deduplicates distinct records within a linear work budget", () => {
  const rows = Array.from({ length: 1000 }, (_, index) => [s("record"), n(index)]);
  expect(unique(rows, false, false, 30000)).toEqual({ kind: "matrix", rows });
});

it.each(["C", "tr_TR.UTF-8", "de_DE.UTF-8"])("preserves typed equality and first spelling in %s", locale => {
  const rows = [[blank], [n(-0)], [n(0)], [s("")], [b(false)], [s("Straße")], [s("STRASSE")],
    [s("Σ")], [s("ς")], [s("I")], [s("i")], [s("ı")], [s("İ")], [s("i\u0307")],
    [s("é")], [s("e\u0301")], [e("#N/A")], [e("#VALUE!")], [e("#N/A")], [e("#n/a")],
    [n(45292)], [s("2024-01-01")], [n(45292)], [n(1)], [b(true)], [s("1")]];
  const indices = [0, 1, 3, 4, 5, 7, 9, 11, 12, 14, 15, 16, 17, 19, 20, 21, 23, 24, 25];
  expect(unique(rows, false, false, 100000, 10000, locale)).toEqual({ kind: "matrix", rows: indices.map(index => rows[index]) });
});

it.each([false, true])("counts complete records and keeps exactly-once order, byColumn=%s", byColumn => {
  const groups = [[s("A"), n(1)], [s("a"), n(1)], [s("a"), n(2)], [s("B"), n(1)], [s("b"), n(1)], [s("C"), n(3)]];
  const orient = (rows: CellValue[][]) => byColumn ? rows[0]!.map((_, column) => rows.map(row => row[column]!)) : rows;
  expect(unique(orient(groups), byColumn)).toEqual({ kind: "matrix", rows: orient([groups[0]!, groups[2]!, groups[3]!, groups[5]!]) });
  expect(unique(orient(groups), byColumn, true)).toEqual({ kind: "matrix", rows: orient([groups[2]!, groups[5]!]) });
  expect(unique(orient([groups[0]!, groups[1]!]), byColumn, true)).toEqual(e("#VALUE!"));
});

it("keeps field boundaries distinct", () => {
  const rows = [[s("ab"), s("c")], [s("a"), s("bc")], [s("a\u0000"), s("bc")], [s("a"), s("\u0000bc")]];
  expect(unique(rows)).toEqual({ kind: "matrix", rows });
});

it("checks equality within a hash collision and counts each record separately", () => {
  // These distinct strings share the 32-bit row hash.
  const a = [s("id-10pd5ow")], b = [s("id-sx0g5o")];
  expect(unique([a, b, a])).toEqual({ kind: "matrix", rows: [a, b] });
  expect(unique([a, b, a], false, true)).toEqual({ kind: "matrix", rows: [b] });
});

it("preserves conditional rejection of byte-string comparisons", () => {
  const byte: CellValue = { kind: "byte-string", value: "YQ==" };
  expect(unique([[n(1), byte], [n(2), byte]])).toEqual({ kind: "matrix", rows: [[n(1), byte], [n(2), byte]] });
  expect(() => unique([[n(1), byte], [n(1), byte]])).toThrow("byte-string comparison");
});

it("enforces cell admission before allocating the index and bounds text work", () => {
  expect(() => unique([[n(1)], [n(2)]], false, false, 0, 1)).toThrow("array limit");
  expect(() => unique([[s("a".repeat(10000))]], false, false, 100)).toThrow("work limit");
});
