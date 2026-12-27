import assert from "node:assert/strict";
import test from "node:test";
import { CsvBudget, CsvParser, type CsvDialect } from "./index.js";

// Recorded CPython 3.12 outputs; ESCAPED_CHAR also enters IN_FIELD in 3.14.
const cases: { name: string; source: string; dialect: CsvDialect; expected: string[][] }[] = [
  { name: "escaped comma then space", source: "\\, tail,next\n", dialect: { skipInitialSpace: true }, expected: [[", tail", "next"]] },
  { name: "escaped space then space", source: "\\  tail,next\n", dialect: { skipInitialSpace: true }, expected: [["  tail", "next"]] },
  { name: "escaped first character then quote", source: "\\a\"x,next\n", dialect: {}, expected: [['a"x', "next"]] },
  { name: "escaped backslash then quote", source: "\\\\\"x,next\n", dialect: {}, expected: [['\\"x', "next"]] },
  { name: "already started field", source: "a\\, tail,next\n", dialect: { skipInitialSpace: true }, expected: [["a, tail", "next"]] },
  { name: "quoted escape", source: '"a\\"x",next\n', dialect: {}, expected: [['a"x', "next"]] },
  { name: "space without skipping", source: "\\, tail,next\n", dialect: {}, expected: [[", tail", "next"]] },
  { name: "QUOTE_NONE", source: "\\a\"x,next\n", dialect: { quoting: 3 }, expected: [['a"x', "next"]] },
  { name: "first quoted escape", source: '"\\a,x",next\n', dialect: {}, expected: [["a,x", "next"]] },
  { name: "escaped Unicode then space", source: "\\😀 tail,next\n", dialect: { skipInitialSpace: true }, expected: [["😀 tail", "next"]] },
  { name: "escaped LF then space and quote", source: '\\\n "x,next\n', dialect: { skipInitialSpace: true }, expected: [['\n "x', "next"]] },
  { name: "escaped CR then space and quote", source: '\\\r "x,next\n', dialect: { skipInitialSpace: true }, expected: [['\r "x', "next"]] },
  { name: "quoted escaped newline", source: '"\\\n x,y",next\n', dialect: { skipInitialSpace: true }, expected: [["\n x,y", "next"]] },
];

for (const c of cases)
  for (const width of [1, 7])
    for (const profile of [undefined, "utf8-sig-permissive-v1"] as const)
      for (const route of ["buffered", "events"]) {
        test(`${c.name}: ${route}, width ${width}, ${profile ?? "default"}`, () => {
          const budget = new CsvBudget({}, new AbortController().signal);
          const rows: string[][] = [];
          let field = "", row: string[] = [];
          const parser = new CsvParser({ ...c.dialect, escape: "\\", ...(profile ? { profile } : {}) }, budget, route === "events" ? {
            text(text) { field += text; },
            field() { row.push(field); field = ""; },
            row() { rows.push(row); row = []; }
          } : undefined);
          try {
            const input = new TextEncoder().encode(c.source);
            for (let i = 0; i < input.length; i += width)
              rows.push(...parser.push(input.subarray(i, i + width)).map(r => r.cells as string[]));
            rows.push(...parser.end().map(r => r.cells as string[]));
            assert.deepEqual(rows, c.expected);
          } finally {
            parser.dispose();
            budget.dispose();
            assert.equal(budget.accounting.retainedBytes, 0);
          }
        });
      }

test("strict profile still rejects a quote after an escaped first character", () => {
  const budget = new CsvBudget({}, new AbortController().signal);
  const parser = new CsvParser({ escape: "\\", profile: "utf8-sig-strict-v1" }, budget);
  try {
    parser.push(new TextEncoder().encode("\\a"));
    assert.throws(() => parser.push(new TextEncoder().encode('"x,next\n')), /Quote inside unquoted field/);
  } finally {
    parser.dispose();
    budget.dispose();
    assert.equal(budget.accounting.retainedBytes, 0);
  }
});

test("preserved space after an escape counts toward the field quota", () => {
  const budget = new CsvBudget({}, new AbortController().signal);
  const parser = new CsvParser({ escape: "\\", skipInitialSpace: true, fieldCharacters: 1 }, budget);
  try {
    parser.push(new TextEncoder().encode("\\,"));
    assert.throws(() => parser.push(new TextEncoder().encode(" ")), /Field character limit exceeded/);
  } finally {
    parser.dispose();
    budget.dispose();
    assert.equal(budget.accounting.retainedBytes, 0);
  }
});
