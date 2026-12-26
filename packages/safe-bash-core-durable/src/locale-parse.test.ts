import assert from 'node:assert/strict';
import test from 'node:test';
import { parse } from './parse.js';

test('locale quote requests the original message before expansion', () => {
  const program = parse('printf %s $"Hello $name"', undefined, [], false, { offset: 0, byteLocale: false });
  assert.deepEqual(program, [{ lists: [], translation: { message: 'Hello $name', offset: 10 } }]);
});

for (const literal of [false, true]) test(`translated word uses saved expansion mode, literal=${literal}`, () => {
  const program = parse('printf %s $"Hello $name"', undefined, [], false, {
    offset: 0, byteLocale: false, translation: { literal, values: [{ message: 'Hello $name', value: 'Hola $name' }] },
  });
  const command = program[0]!.lists[0]!.commands[0]!;
  assert.equal(command.kind, 'simple');
  if (command.kind !== 'simple') return;
  assert.deepEqual(command.words[2]!.parts, literal ? [{ kind: 'text', value: 'Hola $name', quoted: true }] : [
    { kind: 'text', value: 'Hola ', quoted: true }, { kind: 'variable', value: 'name', quoted: true },
  ]);
});

test('untranslated literal quoting retains message escapes', () => {
  const message = 'a\\"b';
  const program = parse('printf %s $"a\\"b"', undefined, [], false, {
    offset: 0, byteLocale: false, translation: { literal: true, values: [{ message, value: null }] },
  });
  const command = program[0]!.lists[0]!.commands[0]!;
  assert.equal(command.kind, 'simple');
  if (command.kind === 'simple') assert.deepEqual(command.words[2]!.parts, [{ kind: 'text', value: message, quoted: true }]);
});

test('translated quotes are removed without retokenizing shell syntax', () => {
  const program = parse('printf %s $"quoted"tail', undefined, [], false, {
    offset: 0, byteLocale: false, translation: { literal: false, values: [{ message: 'quoted', value: 'a"b' }] },
  });
  const command = program[0]!.lists[0]!.commands[0]!;
  assert.equal(command.kind, 'simple');
  if (command.kind === 'simple') assert.deepEqual(command.words[2]!.parts, [
    { kind: 'text', value: 'a', quoted: true }, { kind: 'text', value: 'btail', quoted: false },
  ]);
});

test('locale capture preserves nested command syntax', () => {
  const program = parse('printf %s $"x$(printf \\"%s\\" word)y"', undefined, [], false, { offset: 0, byteLocale: false });
  assert.equal(program[0]!.translation?.message, 'x$(printf \\"%s\\" word)y');
});

test('locale syntax inside an ordinary double quote stays literal', () => {
  const program = parse('printf %s "x$"simple"y"', undefined, [], false, { offset: 0, byteLocale: false });
  const command = program[0]!.lists[0]!.commands[0]!;
  assert.equal(command.kind, 'simple');
  if (command.kind === 'simple') assert.deepEqual(command.words[2]!.parts, [
    { kind: 'text', value: 'x$', quoted: true }, { kind: 'text', value: 'simple', quoted: false }, { kind: 'text', value: 'y', quoted: true },
  ]);
});
