import assert from "node:assert/strict";
import test from "node:test";
import { CsvBudget, CsvParser, type CsvDialect } from "./index.js";

// Recorded CPython 3.12 outputs; quote-tail transitions also match CPython 3.14.
const cases: { name: string; source: string; dialect?: CsvDialect; expected: string[][] }[] = [
  { name: "escape before delimiter", source: '"a"\\,next\n', expected: [["a\\", "next"]] },
  { name: "escape before text", source: '"a"\\x,next\n', expected: [["a\\x", "next"]] },
  { name: "escape at EOF", source: '""\\', expected: [["\\"]] },
  { name: "escape before newline", source: '"a"\\\nnext,row\n', expected: [["a\\"], ["next", "row"]] },
  { name: "doubleQuote false", source: '"a"\\,next\n', dialect: { doubleQuote: false }, expected: [["a,next"]] },
  { name: "inside quotes", source: '"a\\,x",next\n', expected: [["a,x", "next"]] },
  { name: "unquoted", source: 'a\\,x,next\n', expected: [["a,x", "next"]] },
  { name: "ordinary closure", source: '"a",next\n', expected: [["a", "next"]] },
  { name: "escape before CRLF", source: '"a"\\\r\nnext,row\n', expected: [["a\\"], ["next", "row"]] },
  { name: "quote after literal escape", source: '"a"\\",next\n', expected: [['a\\"', "next"]] },
  { name: "later escape in quote tail", source: '"a"x\\,next\n', expected: [["ax,next"]] },
  { name: "doubled quote", source: '"a""b",next\n', expected: [['a"b', "next"]] }
];

for (const c of cases) for (const width of [1, 7])
  for (const profile of [undefined, "utf8-sig-permissive-v1"] as const)
    for (const route of ["buffered", "events"]) {
      test(`${c.name}: ${route}, ${width}-byte chunks, ${profile ?? "default"}`, () => {
        const budget = new CsvBudget({}, new AbortController().signal);
        const rows: string[][] = [];
        let field = "", row: string[] = [];
        const parser = new CsvParser({ escape: "\\", ...c.dialect, ...(profile ? { profile } : {}) }, budget,
          route === "events" ? {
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

for (const doubleQuote of [true, false]) for (const width of [1, 7]) {
  test(`strict-v1 rejects escaped quote tails: doubleQuote=${doubleQuote}, ${width}-byte chunks`, () => {
    const budget = new CsvBudget({}, new AbortController().signal);
    const parser = new CsvParser({ escape: "\\", doubleQuote, profile: "utf8-sig-strict-v1" }, budget);
    try {
      const input = new TextEncoder().encode('"a"\\,next\n');
      assert.throws(() => {
        for (let i = 0; i < input.length; i += width) parser.push(input.subarray(i, i + width));
        parser.end();
      }, { code: "INPUT" });
    } finally {
      parser.dispose();
      budget.dispose();
      assert.equal(budget.accounting.retainedBytes, 0);
    }
  });
}
