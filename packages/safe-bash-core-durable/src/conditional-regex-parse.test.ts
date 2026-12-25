import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from './parse.js';

for (const pattern of ['(a|b)', 'a|b', 'a||b', '(a b)', '[()]', '[[:alpha:]]', '[[]', '[]]', 'a{1,2}', '[[.a.]]', '[']) {
  test('conditional regex token retains GNU grouping: ' + pattern, () => {
    const command = parse('[[ a =~ ' + pattern + ' ]]')[0]!.lists[0]!.commands[0]!;
    assert.equal(command.kind, 'conditional');
    if (command.kind !== 'conditional') return;
    assert.deepEqual(command.nodes, [{ kind: 'test', operator: '=~', words: [0, 1] }]);
    assert.deepEqual(command.words[1]!.parts, [{ kind: 'text', value: pattern, quoted: false }]);
  });
}
for (const pattern of ['a;b', 'a&b', 'a>b', 'a<b', 'a)b', '[a b]', '[(]', '[)]', '(']) {
  test('conditional regex rejects invalid shell token: ' + pattern, () => {
    assert.throws(() => parse('[[ a =~ ' + pattern + ' ]]'), SyntaxError);
  });
}

test('conditional regex retains literal quotes and parses substitutions in parenthesized operands', () => {
  const command = parse('[[ x =~ (a"."$(echo b)|c\\)) ]]')[0]!.lists[0]!.commands[0]!;
  assert.equal(command.kind, 'conditional');
  if (command.kind !== 'conditional') return;
  assert.deepEqual(command.words[1]!.parts, [
    { kind: 'text', value: '(a', quoted: false }, { kind: 'text', value: '.', quoted: true },
    { kind: 'substitution', script: 1, quoted: false }, { kind: 'text', value: '|c', quoted: false },
    { kind: 'text', value: ')', quoted: true }, { kind: 'text', value: ')', quoted: false },
  ]);
  assert.throws(() => parse('[[ x =~ (((x))) ]]', 3), /depth limit/);
});

test('conditional regex stops at an adjacent Boolean and operator', () => {
  const command = parse('[[ a =~ a&&b ]]')[0]!.lists[0]!.commands[0]!;
  assert.equal(command.kind, 'conditional');
  if (command.kind !== 'conditional') return;
  assert.deepEqual(command.nodes, [
    { kind: 'test', operator: '=~', words: [0, 1] },
    { kind: 'test', operator: '-n', words: [2] }, { kind: 'and', left: 0, right: 1 },
  ]);
});
