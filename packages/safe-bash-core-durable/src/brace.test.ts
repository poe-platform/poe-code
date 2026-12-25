import assert from 'node:assert/strict';
import { test } from 'node:test';
import { compileBraces, selectBrace } from './brace.js';
import type { WordPart } from './parse.js';

const text = (value: string): WordPart => ({ kind: 'text', value, quoted: false });

test('brace ranges select distant ordinals without materializing preceding words', () => {
  const range = compileBraces([text('x{1..9223372036854775807}y')], 40)!;
  assert.equal(range.count, '9223372036854775807');
  let work = 0;
  const parts = selectBrace(range, 9223372036854775806n, amount => { work += amount; });
  assert.deepEqual(parts, [text('x9223372036854775807y')]);
  assert.ok(work < 100);
  assert.throws(() => selectBrace(range, 9223372036854775807n, () => {}), /ordinal/i);
  assert.equal(compileBraces([text('{9223372036854775808..9223372036854775809}')], 40), undefined);
  const product = compileBraces([text('{1..1000000}{a,b}{1..1000000}')], 40)!;
  assert.equal(product.count, '2000000000000');
  assert.deepEqual(selectBrace(product, 1999999999999n, () => {}), [text('1000000b1000000')]);
});

test('brace selection retains quoted punctuation and unevaluated AST operands', () => {
  const substitution: WordPart = { kind: 'substitution', script: 7, quoted: false };
  const quoted: WordPart = { kind: 'text', value: ',}', quoted: true };
  const expression = compileBraces([text('{a,'), substitution, quoted, text(',b}')], 40)!;
  assert.equal(expression.count, '3');
  assert.deepEqual(selectBrace(expression, 1n, () => {}), [substitution, quoted]);
  assert.equal(compileBraces([{ kind: 'text', value: '{a,b}', quoted: true }], 40), undefined);
  assert.throws(() => compileBraces([text('{a,{b,{c,d}}}')], 1), /depth/i);
  assert.throws(() => selectBrace(expression, 0n, () => { throw new Error('work exhausted'); }), /work exhausted/);
});
