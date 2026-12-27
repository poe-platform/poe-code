import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const signal of ['TSTP', 'TTIN', 'TTOU'] as const) for (const disposition of ['default', 'catch', 'ignore']) test('job-control stop disposition survives recovery: ' + signal + '/' + disposition, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], controller = new AbortController();
  const commands = new CommandRegistry([{ name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = (disposition === 'default' ? 'trap : USR1; ' : 'trap ' + (disposition === 'catch' ? "'record caught'" : "''") + ' ' + signal + '; ') + 'record ready';
  let execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  try {
    for (let count = 0; count < 150; count++) { const event = await execution.step(); if (event.kind === 'before-dispatch' && event.args[1] === 'ready') break; }
    execution.deliverSignal(signal); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    const event = await execution.step(); assert.equal(event.kind, 'signal'); if (event.kind !== 'signal') throw new Error('Missing signal boundary');
    assert.equal(event.signal, signal); assert.equal(event.action, disposition === 'default' ? 'stop' : disposition === 'catch' ? 'trap' : 'ignore');
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, signal: controller.signal, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    if (disposition === 'default') {
      const forged = JSON.parse(execution.snapshot()) as Snapshot;
      forged.traps[signal] = forged.traps.USR1!;
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i);
      let advanced = false; const pending = execution.step().then(() => { advanced = true; });
      await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(advanced, false); assert.equal(rows.length, 0);
      execution.deliverSignal('CONT'); await pending;
    }
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, disposition === 'catch' ? [['caught'], ['ready']] : [['ready']]);
  } finally { controller.abort(); await fs.destroy(); }
});

for (const signal of ['TSTP', 'TTIN', 'TTOU'] as const) test('stopped jobs preserve the controlling signal in waits and long listings: ' + signal, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'child', execute: () => ({ exitCode: 7 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; child & wait "$!"; record "$?"; jobs; jobs -l; bg; wait "$!"; record "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(); if (event.kind === 'background-started') execution.deliverSignal(signal, event.child);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [[signal === 'TSTP' ? '148' : signal === 'TTIN' ? '149' : '150'], ['7']]);
    const label = signal === 'TSTP' ? 'Stopped' : signal === 'TTIN' ? 'Stopped (tty input)' : 'Stopped (tty output)';
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Stopped                 child\n[1]+ 3 ' + label.padEnd(24) + 'child\n[1]+ child &\n');
  } finally { await fs.destroy(); }
});

for (const signal of ['TSTP', 'TTIN', 'TTOU'] as const) test('CONT and stop signals cancel each other while queued: ' + signal, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = ':';
  try {
    let execution = new DurableExecution(source, { fs, commands });
    execution.deliverSignal(signal); execution.deliverSignal('CONT');
    let saved = JSON.parse(execution.snapshot()) as Snapshot; assert.deepEqual(saved.signals, ['CONT']);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    execution.deliverSignal(signal); saved = JSON.parse(execution.snapshot()) as Snapshot; assert.deepEqual(saved.signals, [signal]);
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    await execution.step(); assert.equal((JSON.parse(execution.snapshot()) as Snapshot).stopped, signal);
    execution.deliverSignal('KILL'); await execution.run(); assert.equal(execution.result.exitCode, 137);
  } finally { await fs.destroy(); }
});

test('mixed pipeline stop signals retain each stage and the first-stage wait status', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], stopped: string[] = [];
  const commands = new CommandRegistry([
    { name: 'left', execute: () => ({ exitCode: 7 }) },
    { name: 'right', execute: () => ({ exitCode: 8 }) },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'set -m; left | right & last=$!; wait "$last"; record "$?"; jobs -l; bg; wait "$last"; record "$?"';
  let execution = new DurableExecution(source, { fs, commands }), validated = false;
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && ['left', 'right'].includes(String(event.args[0])) && !stopped.includes(event.task!)) {
        stopped.push(event.task!); execution.deliverSignal(event.args[0] === 'left' ? 'TSTP' : 'TTIN', event.task);
      }
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      if (!validated && saved.jobs[0]?.stopped) {
        validated = true;
        for (const mutation of ['job', 'process', 'fatal']) {
          const forged = structuredClone(saved), job = forged.jobs[0]!;
          if (mutation === 'job') job.stopped!.signal = 'TTOU';
          if (mutation === 'process') job.processes![0]!.stopped = 'TTOU';
          if (mutation === 'fatal') Object.assign(job.processes![0]!, { signal: 'TSTP' });
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { fs, commands }), /snapshot/i, mutation);
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(validated, true);
    assert.deepEqual(rows, [['148'], ['8']]);
    assert.equal(new TextDecoder().decode(execution.result.stdout), "[1]+ 4 Stopped                 left\n     5 Stopped (tty input)     | right\n[1]+ left | right &\n");
  } finally { await fs.destroy(); }
});

test('a caught job-control stop waits for an invocation result and preserves it through its handler', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 7 }; } },
    { name: 'record', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = 'trap \'record caught "$?"\' TSTP; gate; record after "$?"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 150; count++) if ((await execution.step()).kind === 'command-started') break;
    execution.deliverSignal('TSTP');
    execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    let advanced = false; const pending = execution.step().then(() => { advanced = true; });
    await new Promise<void>(resolve => setImmediate(resolve)); assert.equal(advanced, false);
    release.resolve(); await pending;
    for (let count = 0; count < 250 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['caught', '7'], ['after', '7']]);
  } finally { release.resolve(); await fs.destroy(); }
});

test('a live run acknowledges pause while all tasks are stopped', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), stopped = Promise.withResolvers<void>();
  const execution = new DurableExecution(':', { fs, commands });
  execution.deliverSignal('TTIN');
  const running = execution.run({ onBoundary: event => { if (event.kind === 'signal' && event.action === 'stop') stopped.resolve(); } });
  try {
    await stopped.promise; await execution.pause(); assert.equal(execution.executionState, 'paused');
    const restored = DurableExecution.restore(':', execution.snapshot(), { fs, commands, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).stopped, 'TTIN');
    restored.deliverSignal('CONT'); await restored.run(); assert.equal(restored.result.exitCode, 0);
    execution.deliverSignal('CONT'); execution.resume(); await running; assert.equal(execution.result.exitCode, 0);
  } finally { if (execution.executionState === 'paused') { execution.deliverSignal('CONT'); execution.resume(); } await running; await fs.destroy(); }
});
