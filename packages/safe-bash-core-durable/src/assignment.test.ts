import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('arguments expand before prefix assignments, which retain left-to-right lookup across restores', async () => {
  const fs = createMemoryFuseFileSystem();
  const rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'record', execute: context => {
    rows.push([...context.args, context.env.x ?? '', context.env.y ?? '']); return { exitCode: 0 };
  } }]);
  const source = 'x=1; x=$((x=2)) record "$x"; record "$x"; x=old; x=first y=$x record "$x" "$y"; record "$x" "$y"; unset x; x=${x:=new} record "$x"; record "$x"; x=old; x=first y=$x; record "$x" "$y"';
  try {
    for (const restore of [false, true]) {
      rows.length = 0;
      let execution = new DurableExecution(source, { commands, fs });
      for (let count = 0; count < 160; count++) {
        const event = await execution.step();
        if (restore) execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
        if (event.kind === 'finished') break;
      }
      assert.equal(execution.executionState, 'finished');
      assert.deepEqual(rows, [['1', '2', ''], ['2', '', ''], ['old', '', 'first', 'first'], ['old', '', '', ''], ['', 'new', ''], ['new', '', ''], ['first', 'first', '', '']]);
    }
  } finally { await fs.destroy(); }
});

test('live pause preserves expanded arguments while a signal changes the next prefix value', async () => {
  const fs = createMemoryFuseFileSystem();
  const effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 0 }; } },
    { name: 'record', execute: context => { effects.push(`${context.args[0]}:${context.env.x}`); return { exitCode: 0 }; } },
  ]);
  const source = 'x=old; trap "x=changed" USR1; x=$(emit "$x") record "$(emit "$x")"';
  const execution = new DurableExecution(source, { commands, fs });
  const reached = Promise.withResolvers<void>();
  let paused = false;
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'substitution-enter' && effects.length === 1 && !paused) { paused = true; reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise;
    await execution.pause();
    assert.deepEqual(effects, ['old']);
    execution.deliverSignal('USR1');
    execution.resume();
    await running;
    assert.deepEqual(effects, ['old', 'changed', 'old:changed']);
  } finally { if (execution.executionState === 'paused') execution.resume(); await running; await fs.destroy(); }
});

test('snapshot validation rejects expansion cursors crossing the prefix boundary', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = 'x=chosen effect';
  try {
    const execution = new DurableExecution(source, { commands, fs });
    assert.equal((await execution.step()).kind, 'before-command');
    const initial = execution.snapshot();
    for (const mutate of [
      (state: Snapshot) => { state.version = 29 as Snapshot['version']; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'simple') frame.word = 0; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'simple') frame.assignments.x = 'forged'; },
    ]) {
      const state = JSON.parse(initial) as Snapshot;
      mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /Invalid durable shell snapshot/);
    }
    assert.equal((await execution.step()).kind, 'before-dispatch');
    const expanded = execution.snapshot();
    for (const mutate of [
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'simple') frame.word++; },
      (state: Snapshot) => { const frame = state.frames.at(-1)!; if (frame.kind === 'simple') frame.assignments.unknown = 'forged'; },
    ]) {
      const state = JSON.parse(expanded) as Snapshot;
      mutate(state);
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs }), /Invalid durable shell snapshot/);
    }
    assert.equal(effects, 0);
    await DurableExecution.restore(source, expanded, { commands, fs }).run();
    assert.equal(effects, 1);
  } finally { await fs.destroy(); }
});

test('argument, prefix and redirect substitutions run in order exactly once through fresh recovery', async () => {
  const fs = createMemoryFuseFileSystem();
  const effects: string[] = [];
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => {
      effects.push(context.args[0]!); await context.stdout.write(new TextEncoder().encode(context.args[0])); return { exitCode: 7 };
    } },
    { name: 'record', execute: async context => {
      effects.push(`record:${context.args.join('|')}:${context.env.x ?? ''}`);
      await context.stdout.write(new TextEncoder().encode('written')); return { exitCode: 0 };
    } },
  ]);
  const source = 'x=$(emit prefix) record "$(emit argument)" >$(emit /out); x=$(emit only); record "$?" "$x"; x=$(emit gone-prefix) $(emit ""); record "$?" "$x"';
  try {
    let execution = new DurableExecution(source, { commands, fs });
    for (let count = 0; count < 180; count++) {
      const event = await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      if (event.kind === 'finished') break;
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(effects, ['argument', 'prefix', '/out', 'record:argument:prefix', 'only', 'record:7|only:', '', 'gone-prefix', 'record:7|gone-prefix:']);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), 'written');
    assert.equal(execution.files.size, 0);
    assert.equal(execution.result.stderr.length, 0);
  } finally { await fs.destroy(); }
});
