import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse, type Script } from './parse.js';

for (const source of ['f()\n', 'record value', 'record value\\\n', 'record "first\n', 'if :; then\n', 'record $(\n', 'record <(\n', 'read x <<EOF\nbody\n', 'read x <<EOF\nbody\nEOF', 'record a &&\n']) {
  test('incomplete stream leaves compiled AST untouched: ' + JSON.stringify(source), () => {
    const scripts = parse(':'); const before = structuredClone(scripts);
    assert.throws(() => parse(source, undefined, scripts, false, { offset: 0, byteLocale: false, partial: true }), error => error instanceof SyntaxError && error.name === 'IncompleteSource');
    assert.deepEqual(scripts, before);
  });
}
for (const source of ['record value\n', 'record "first\nsecond"\n', 'if :; then\nrecord body\nfi\n', 'read x <<EOF\nbody\nEOF\n']) test('complete streamed input unit matches ordinary parsing: ' + JSON.stringify(source), () => {
  const scripts: Script[] = [];
  parse(source, undefined, scripts, false, { offset: 0, byteLocale: false, partial: true });
  assert.deepEqual(scripts, parse(source, undefined, [], false, { offset: 0, byteLocale: false }));
});
test('a malformed complete stream line is a syntax error and EOF accepts a final unterminated line', () => {
  assert.throws(() => parse('record ok; )\n', undefined, [], false, { offset: 0, byteLocale: false, partial: true }), error => error instanceof SyntaxError && error.name !== 'IncompleteSource');
  assert.equal(parse('record last', undefined, [], false, { offset: 0, byteLocale: false })[0]!.lists.length, 1);
});
