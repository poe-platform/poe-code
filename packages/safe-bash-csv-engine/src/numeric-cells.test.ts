import assert from "node:assert/strict";
import test from "node:test";
import { CsvBudget, CsvParser, serializeRow } from "./index.js";

// Python csv QUOTE_NONNUMERIC/QUOTE_STRINGS and float() contract:
// unquoted numbers retain their numeric value until the writer formats them.
for (const quoting of [2, 4] as const) {
  test(`quoting ${quoting} retains numeric cells across byte splits`, () => {
    const bytes = new TextEncoder().encode('0,-0,1e-999,"0",nan,inf,-inf,٢,１２.٥,𝟛_٤e١\n');
    for (let split = 0; split <= bytes.length; split++) {
      const budget = new CsvBudget({}, new AbortController().signal);
      const parser = new CsvParser({ quoting }, budget);
      try {
        const rows = [...parser.push(bytes.subarray(0, split)), ...parser.push(bytes.subarray(split)), ...parser.end()];
        assert.deepEqual(rows.map(row => row.cells), [[0, -0, 0, "0", NaN, Infinity, -Infinity, 2, 12.5, 340]]);
        assert.equal(serializeRow(rows[0]!.cells, budget), '0.0,-0.0,0.0,0,nan,inf,-inf,2.0,12.5,340.0\n');
      } finally { parser.dispose(); budget.dispose(); }
    }
  });

  test(`quoting ${quoting} rejects nondecimal digits and malformed floats`, () => {
    for (const value of ['²', '①', '١__٢', '١_e٢', '0x10', ' ', '\ufeff1', '\u001c1', '١٫٢']) {
      const budget = new CsvBudget({}, new AbortController().signal);
      const parser = new CsvParser({ quoting }, budget);
      try { assert.throws(() => parser.push(new TextEncoder().encode('"n"\n' + value + '\n')), { code: 'INPUT' }, value); }
      finally { parser.dispose(); budget.dispose(); }
    }
  });
}
