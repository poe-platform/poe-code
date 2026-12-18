import assert from 'node:assert/strict';
import test from 'node:test';
import { CsvBudget, CsvParser, resolveColumns, quoteCsvDiagnostic } from './index.js';

// Recorded csvkit 2.2.0 column diagnostics (Python 3.12).
test('csvkit selectors explain invalid names, positions and ranges', () => {
  for (const [include, message] of [
    ['missing', "ColumnIdentifierError: Column 'missing' is invalid. It is neither an integer nor a column name. Column names are: 'a', 'b'"],
    ['0', 'ColumnIdentifierError: Column 0 is invalid. Columns are 1-based.'],
    ['3', "ColumnIdentifierError: Column 3 is invalid. The last column is 'b' at index 2."],
    ['a-z', 'ColumnIdentifierError: Invalid range %s. Ranges must be two integers separated by a - or : character.'],
  ] as const) {
    const budget = new CsvBudget({}, new AbortController().signal);
    try { assert.throws(() => resolveColumns({ include }, ['a', 'b'], budget), { code: 'INPUT', message }); }
    finally { budget.dispose(); }
  }
  const budget = new CsvBudget({}, new AbortController().signal);
  try {
    assert.deepEqual(resolveColumns({ include: 'b,1', exclude: 'missing' }, ['a', 'b'], budget), [1, 0]);
  } finally { budget.dispose(); }
});

test('diagnostic quoting and large header lists remain bounded', () => {
  const budget = new CsvBudget({}, new AbortController().signal);
  try {
    assert.equal(quoteCsvDiagnostic("a'b", budget), '"a\'b"');
    assert.equal(quoteCsvDiagnostic('a\n\u00a0', budget), "'a\\n\\xa0'");
  } finally { budget.dispose(); }
  const bounded = new CsvBudget({ retainedBytes: 500 }, new AbortController().signal);
  try {
    assert.throws(() => resolveColumns({ include: 'missing' }, ['a'.repeat(100)], bounded), { code: 'LIMIT' });
  } finally { bounded.dispose(); }
});

test('ordinary reader failures retain csvkit exception diagnostics', () => {
  for (const [dialect, input, message] of [
    [{ delimiter: 'xx' }, '', 'TypeError: "delimiter" must be a 1-character string'],
    [{ quote: '' }, '', 'TypeError: "quotechar" must be a 1-character string'],
    [{ escape: 'xx' }, '', 'TypeError: "escapechar" must be a 1-character string'],
    [{ quoting: 2 }, 'name\n', "ValueError: could not convert string to float: 'name'"],
    [{ quoting: 2 }, '"name"\n1e\n', "ValueError: could not convert string to float: '1e'"],
    [{ fieldCharacters: 2 }, 'abc\n', 'FieldSizeLimitError: CSV contains a field longer than the maximum length of 2 characters on line 1. Try raising the maximum with the field_size_limit parameter, or try setting quoting=csv.QUOTE_NONE.'],
  ] as const) {
    const budget = new CsvBudget({}, new AbortController().signal);
    try {
      assert.throws(() => new CsvParser({ ...dialect, profile: 'utf8-sig-permissive-v1' }, budget).push(new TextEncoder().encode(input)), { code: 'INPUT', message });
    } finally { budget.dispose(); }
  }
});
