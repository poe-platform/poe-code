import assert from 'node:assert/strict';
import test from 'node:test';
import cases from './wrapped-output-cases.json' with {type: 'json'};
import {formatQueryParts, type QueryOutputOptions} from './query-output.js';

// Expected output captured from the SQLite 3.51.0 shell.
for (const item of cases) test(`sqlite aligned wrapping: ${item.name}`, () => {
  const parts = formatQueryParts(item, {mode: item.mode as QueryOutputOptions['mode'], widths: item.widths,
    showHeaders: true, nullValue: '', insertTable: '', colSeparator: '|', rowSeparator: '\n'});
  assert.equal([...parts].join(''), item.stdout);
});

test('sqlite wrapping keeps BLOB fragments bounded across UTF-8 boundaries', () => {
  const text = 'a'.repeat(4095) + '😀' + 'b'.repeat(5000);
  const parts = [...formatQueryParts({columns: ['label'], rows: [[new TextEncoder().encode(text)], [null]]}, {
    mode: 'column', widths: [-2], showHeaders: true, nullValue: 'xyz',
    insertTable: '', colSeparator: '|', rowSeparator: '\n'
  })];
  assert.ok(parts.every(part => part.length <= 4096));
  const characters = [...text];
  let expected = 'la\n--\n';
  for (let i = 0; i < characters.length; i += 2) {
    const line = characters.slice(i, i + 2).join('');
    expected += (i + 1 === characters.length ? ' ' : '') + line + '\n';
  }
  assert.equal(parts.join(''), expected + '\nxy\n z\n');
});
