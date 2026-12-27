import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import { matchPattern } from './pattern.js';
import type { Snapshot } from './machine.js';

test('extended shell patterns handle alternatives, repetition, complement and literal parentheses', () => {
  for (const [value, pattern, expected] of [
    ['ab', '@(a|ab)', true], ['aab', '@(a|ab)', false], ['', '?()', true], ['', '+()', true], ['', '!()', false],
    ['ababa', '+(a|b)', true], ['ababx', '*(a|b)', false], ['ababx', '*(a|b)x', true], ['x', '?(a|b)x', true],
    ['foo', '!(foo)', false], ['foobar', '!(foo)bar', false], ['fooxbar', '!(foo)bar', true],
    ['foo', '!(!(foo))', true], ['bar', '!(!(foo))', false], ['a(b)', '@(a(b)|x)', true],
    ['a|b', '@(a\\|b|x)', true], ['a)b', '@(a\\)b|x)', true], ['a', '@([a-c]|x)', true],
    ['abc', '@(a|+(b|c))', false], ['bccb', '@(a|+(b|c))', true], ['', '*(|a)', true], ['aa', '+(|a)', true],
    ['a', '@(a', false], ['(a', '*(a', false], ['x', '\\@(x)', false], ['@(x)', '\\@(x)', true],
    ['é', '@([[:alpha:]]|x)', true], ['💡', '@(?|x)', true],
  ] as const) assert.equal(matchPattern(value, pattern, () => {}, true, true), expected, `${value} / ${pattern}`);
  assert.equal(matchPattern('a', '@(a)', () => {}, true), false);
});

test('conditional extended patterns preserve quoted pieces and nested substitutions across every checkpoint', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'effect', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('a')); return { exitCode: 0 }; } },
  ]);
  const source = `[[ aaab == +(a)b ]]; record "$?";
    [[ '' == ?(a) && '' == *(a) ]]; record "$?";
    [[ 'a(b)' == @(a(b)|x) && 'a|b' == @("a|b"|x) ]]; record "$?";
    [[ aaab == @($(effect)|x)+(a)b ]]; record "$?";
    pattern='@(a|b)'; [[ a == $pattern ]]; record "$?"; [[ a == "$pattern" ]]; record "$?";
    [[ foo == !(!(foo)) && fooxbar == !(foo)bar ]]; record "$?";
    [[ x == x || x == @($(effect)|x) ]]; record "$?"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 1);
    assert.deepEqual(rows, [['0'],['0'],['0'],['0'],['0'],['1'],['0'],['0']]);
  } finally { await fs.destroy(); }
});

test('extended pattern evaluation is bounded, handles empty repetitions and does not use the JavaScript call stack', () => {
  const pattern = '@('.repeat(2000) + 'a' + ')'.repeat(2000);
  let work = 0;
  assert.equal(matchPattern('a', pattern, amount => { work += amount; if (work > 100000) throw new Error('work limit'); }, false, true), true);
  assert.ok(work > pattern.length);
  work = 0;
  assert.throws(() => matchPattern('a'.repeat(1000), '*(!(b))x', amount => {
    work += amount; if (work > 10000) throw new Error('work limit');
  }, false, true), /work limit/);
  assert.equal(matchPattern('aaa', '*(|+(|a))', () => {}, false, true), true);
  work = 0;
  assert.equal(matchPattern('a'.repeat(10000), '@(a*)', amount => {
    work += amount; if (work > 200000) throw new Error('work limit');
  }, false, true), true);
});

test('extended conditional grammar rejects incomplete groups and enforces restored syntax ceilings', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Invalid pattern ran a command'); } }]);
  try {
    for (const pattern of ['@(a', '+(a|@(b)', '!(', '@([)]|x)']) {
      assert.throws(() => new DurableExecution(`effect; [[ x == ${pattern} ]]`, { fs, commands }), SyntaxError, pattern);
    }
    const source = '[[ a == @(@(a)) ]]', execution = new DurableExecution(source, { fs, commands });
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    state.limits.maxSyntaxDepth = 2;
    assert.throws(() => new DurableExecution(source, { fs, commands, limits: state.limits }), /depth/i);
    assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /depth|snapshot/i);
    const malformed = new DurableExecution(`pattern='@(a'; [[ a == $pattern ]]`, { fs, commands });
    await malformed.run(); assert.equal(malformed.result.exitCode, 1);
  } finally { await fs.destroy(); }
});

test('extended patterns retain malformed bytes, selected locales and quoted operators across snapshots', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `x=$'\\xff'; p=$'@(\\xff|x)'; [[ $x == $p ]]; record "$?";
    [[ $x == !($'\\xfe') ]]; record "$?";
    LC_ALL=C; [[ é == @(?|x) ]]; record "$?"; [[ é == @(??|x) ]]; record "$?";
    LC_ALL=C.UTF-8; [[ é == @(?|x) ]]; record "$?"; [[ é == @(??|x) ]]; record "$?";
    [[ '@(a)' == "@(a)" ]]; record "$?"; [[ a == @("a"|x) ]]; record "$?"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, [['0'],['0'],['1'],['0'],['0'],['1'],['0'],['0']]);
  } finally { await fs.destroy(); }
});

test('extended conditional matching charges the cumulative pattern budget before subsequent effects', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Exhausted pattern budget continued'); } }]);
  const source = '[[ a == @(a|b) ]]; [[ aaaaaa == *(!(b))x ]] || effect';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'after-command') execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    const state = JSON.parse(execution.snapshot()) as Snapshot;
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { maxPatternSteps: state.patternSteps + 30 }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await assert.rejects(execution.run(), /pattern.*limit/i);
    assert.equal(execution.executionState, 'failed');
  } finally { await fs.destroy(); }
});
