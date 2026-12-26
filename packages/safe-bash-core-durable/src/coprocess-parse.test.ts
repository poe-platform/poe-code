import assert from 'node:assert/strict';
import { test } from 'node:test';
import { parse } from './parse.js';

test('coprocess syntax retains expanded names and one command inside an outer pipeline', () => {
  for (const source of ['coproc worker { :; }', 'coproc "$name" { :; }', 'coproc { :; }', 'coproc printf hi', 'coproc worker printf hi']) {
    const program = parse(source), command = program[0]!.lists[0]!.commands[0]!;
    assert.equal(command.kind, 'coproc');
    if (command.kind !== 'coproc') assert.fail('Missing coprocess command');
    const body = program[command.body]!.lists[0]!.commands[0]!;
    assert.equal(body.kind, source.includes('{') ? 'group' : 'simple');
    assert.equal(command.words.length, source.startsWith('coproc worker {') || source.includes('$name') ? 1 : 0);
  }
  const program = parse('! coproc worker { :; } | :'), pipeline = program[0]!.lists[0]!.commands[0]!;
  assert.equal(pipeline.kind, 'pipeline');
  if (pipeline.kind !== 'pipeline') assert.fail('Missing pipeline');
  assert.equal(pipeline.negate, true);
  assert.equal(program[pipeline.stages[0]!]!.lists[0]!.commands[0]!.kind, 'coproc');
  assert.equal(program[pipeline.stages[1]!]!.lists[0]!.commands[0]!.kind, 'simple');
  for (const source of ['coproc', 'coproc ! :', 'coproc worker { :;', 'f() coproc { :; }']) assert.throws(() => parse(source), SyntaxError);
});
