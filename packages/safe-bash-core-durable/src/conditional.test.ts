import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { mkdirFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('conditional AST frames preserve quoting, patterns, grouping and lazy substitutions across every boundary', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'effect', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('x')); return { exitCode: 0 }; } },
  ]);
  const source = `value='a b'; [[ $value == 'a b' ]]; record "$?";
    [[ $value == a* && ! -z $value ]]; record "$?";
    [[ $value == "a*" ]]; record "$?"; [[ -n "" || -z "" ]]; record "$?";
    [[ ( x == x || $(effect) ) && ( x != y ) ]]; record "$?";
    [[ 1 == 2 && $(effect) ]]; record "$?"; [[ a < b ]]; record "$?";
    [[ $(effect) == x ]]; record "$?"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 350 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.deepEqual(rows, [['0'],['0'],['1'],['0'],['0'],['1'],['0'],['0']]); assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test('conditional unary syntax errors reject the whole input before commands run', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { assert.fail('Malformed input executed'); } }]);
  try {
    for (const expression of ['-n', '-z', '! -n', '( -n )', '( -z ) || x', '-n && x', 'x -eq', '']) {
      assert.throws(() => new DurableExecution(`effect; [[ ${expression} ]]`, { fs, commands }), SyntaxError, expression);
    }
  } finally { await fs.destroy(); }
});

test('conditional selected operands and pending arithmetic assignments survive signal handlers', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `value=before; a=1; trap 'value=after; a=9' USR1;
    [[ $value == before ]]; record "$?" "$value"; a=1; [[ a++ -eq $a ]]; record "$?" "$a"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 170 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-conditional-test' && event.operator === '==' || event.kind === 'before-arithmetic-assignment') execution.deliverSignal('USR1');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0','after'],['0','2']]);
  } finally { await fs.destroy(); }
});

test('conditional errors obey boolean control flow, errexit and nounset through pipeline task recovery', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const fixtures: [string, string[][], number][] = [
    [`[[ 1/0 -eq 0 || x == x ]]; record "$?"; [[ ! 1/0 -eq 0 ]]; record "$?"`, [['0'],['0']], 0],
    [`set -e; trap 'record "$?"' EXIT; [[ x == y ]]; record bad`, [['1']], 1],
    [`set -u; trap 'record "$?"' EXIT; [[ missing -eq 1 ]]; record bad`, [['127']], 127],
    [`set -o pipefail; [[ x == y ]] | :; record "$?"`, [['1']], 0],
  ];
  try {
    for (const [source, expected, status] of fixtures) {
      rows.length = 0;
      let execution = new DurableExecution(source, { fs, commands });
      for (let count = 0; count < 170 && execution.executionState !== 'finished'; count++) {
        await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished', source); assert.deepEqual(rows, expected, source); assert.equal(execution.result.exitCode, status, source);
    }
  } finally { await fs.destroy(); }
});

test('restore rejects forged conditional branches and operand progress before dispatch', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = '[[ x == x && y == y ]] && effect';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    while ((await execution.step()).kind !== 'before-conditional-test') { /* Reach selected operands. */ }
    for (const mutation of ['root', 'child', 'phase', 'operands', 'arithmetic', 'unreachable']) {
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === 'conditional')!;
      assert.equal(frame.kind, 'conditional');
      if (mutation === 'root') frame.stack[0]!.node = 0;
      else if (mutation === 'child') frame.stack[1]!.node = 1;
      else if (mutation === 'phase') frame.stack[0]!.phase = 'enter';
      else if (mutation === 'operands') frame.operands.pop();
      else if (mutation === 'arithmetic') frame.numbers.push('3');
      else frame.phase = 'walk';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, mutation);
    }
    assert.equal(effects, 0); await execution.run(); assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test('conditional arithmetic retains recursive assignments and skips unselected operands', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = `a=0; expr='a=3,4'; [[ expr -eq 4 ]]; record "$a" "$?";
    [[ 1 -eq 1 || $(effect) -eq 0 ]]; record "$?";
    [[ 1 -eq 2 && $(effect) -eq 0 ]]; record "$?"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['3','0'],['0'],['1']]); assert.equal(effects, 0);
  } finally { await fs.destroy(); }
});

test('conditional restore enforces saved syntax limits for grouping, boolean branches and operand expansions', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const source of ['[[ ( ( x ) ) ]]', '[[ ! ! x ]]', '[[ x || x && x ]]', '[[ ${x:-${y:-z}} ]]']) {
      const execution = new DurableExecution(source, { fs, commands });
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      state.limits.maxSyntaxDepth = 1;
      assert.throws(() => new DurableExecution(source, { fs, commands, limits: state.limits }), /depth/i, source);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot|depth/i, source);
    }
    const source = '[[ x ]]';
    const execution = new DurableExecution(source, { fs, commands, limits: { maxSyntaxDepth: 1 } });
    await DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }).run();
  } finally { await fs.destroy(); }
});

test('conditional arithmetic snapshots reject phases inconsistent with pending writes and errors', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const source of ['[[ a++ -eq 0 ]]', '[[ 1/0 -eq 0 ]]']) {
      const execution = new DurableExecution(source, { fs, commands });
      let event;
      do { event = await execution.step(); } while (event.kind !== 'before-arithmetic-assignment' && event.kind !== 'before-arithmetic-error');
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === 'conditional')!;
      assert.equal(frame.kind, 'conditional');
      if (event.kind === 'before-arithmetic-assignment') {
        for (const phase of ['error', 'result'] as const) {
          frame.phase = phase;
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i, phase);
        }
      } else {
        frame.phase = 'numeric';
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
      }
      await DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }).run();
    }
  } finally { await fs.destroy(); }
});

test('conditional filesystem predicates use borrowed filesystem authority and restore their selected results', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await mkdirFusePath(fs, '/dir'); await writeFuseFile(fs, '/file', new Uint8Array([255]));
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `[[ -e /file && -f /file && -s /file && -d /dir && ! -e /missing ]]; record "$?";
    [[ /file -ef /file ]]; record "$?"; [[ -f /dir || -d /file ]]; record "$?"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 220 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0'],['0'],['1']]); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('conditional byte operands, patterns, filenames and error events retain their exact data through restore', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  await writeFuseFile(fs, '/file', new Uint8Array([1]));
  const lookup = fs.lookup.bind(fs);
  let rawLookups = 0;
  fs.lookup = (parent, name, options) => {
    assert.deepEqual([...name], [255]); rawLookups++;
    return lookup(parent, new TextEncoder().encode('file'), options);
  };
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = Uint8Array.from([...new TextEncoder().encode(`x='`), 255, ...new TextEncoder().encode(`';
    [[ $x == "$x" && $x == ? && -f /$x ]]; record "$?";
    [[ $x == a* ]]; record "$?";
    [[ $x -eq 0 || x == x ]]; record "$?"`)]);
  let execution = new DurableExecution(source, { fs, commands }), raw = 0, errors = 0;
  try {
    for (let count = 0; count < 160 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-conditional-test') for (const operand of event.operands) {
        if (Array.isArray(operand)) { assert.ok(operand.includes(255)); operand.fill(0); raw++; }
      }
      if (event.kind === 'before-arithmetic-error') { assert.ok(Array.isArray(event.message)); assert.ok(event.message.includes(255)); event.message.fill(0); errors++; }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['0'],['1'],['0']]);
    assert.ok(raw >= 6); assert.equal(rawLookups, 1); assert.equal(errors, 1); assert.ok(execution.result.stderr.includes(255));
  } finally { await fs.destroy(); }
});

test('conditional commands retain command, arithmetic and pattern accounting across restores', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  try {
    for (const limit of ['maxCommands', 'maxArithmeticSteps', 'maxPatternSteps'] as const) {
      const source = '[[ a++ -eq 0 ]]; [[ a++ -eq 1 && a == a* ]]';
      let execution = new DurableExecution(source, { fs, commands });
      while ((await execution.step()).kind !== 'after-command') execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      const state = JSON.parse(execution.snapshot()) as Snapshot;
      const spent = limit === 'maxCommands' ? state.commands : limit === 'maxArithmeticSteps' ? state.arithmeticSteps : state.patternSteps;
      assert.ok(spent > 0);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, limits: { [limit]: spent }, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      const saved = execution.snapshot();
      execution = DurableExecution.restore(source, saved, { fs, commands, limits: { [limit]: spent + 1000 } });
      assert.equal((JSON.parse(execution.snapshot()) as Snapshot).limits[limit], spent);
      await assert.rejects(execution.run(), /limit/i, limit);
    }
  } finally { await fs.destroy(); }
});
