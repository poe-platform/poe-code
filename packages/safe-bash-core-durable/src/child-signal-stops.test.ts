import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

// Bash reports stopped children to CHLD handlers in monitor mode. CONT does not notify.
for (const monitor of [false, true]) for (const signal of ['STOP', 'TSTP', 'TTIN', 'TTOU'] as const)
  for (const pipeline of [false, true]) test(`child stop notifications survive recovery: ${monitor}/${signal}/${pipeline}`, async () => {
    const fs = createMemoryFuseFileSystem(), rows: string[][] = [], stopped = new Set<string>();
    let effects = 0, stops = 0;
    const commands = new CommandRegistry([
      { name: 'effect', execute: () => { effects++; return { exitCode: 7 }; } },
      { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
    ]);
    const source = `${monitor ? 'set -m;' : ''} trap 'echo child' CHLD; ${pipeline ? 'effect | effect' : 'effect'} & wait "$!"`;
    let execution = new DurableExecution(source, { fs, commands });
    try {
      for (let step = 0; step < 800 && execution.executionState !== 'finished'; step++) {
        const event = await execution.step();
        if (event.kind === 'before-dispatch' && event.args[0] === 'effect' && !stopped.has(event.task!)) {
          stopped.add(event.task!); execution.deliverSignal(signal, event.task);
        }
        if (event.kind === 'signal' && event.action === 'stop') {
          stops++;
          const saved = JSON.parse(execution.snapshot()) as Snapshot;
          assert.ok(!monitor || saved.childSignals > 0 || saved.frames.some(frame =>
            (frame.kind === 'trap' || frame.kind === 'signal') && frame.signal === 'CHLD'),
          'a stop queues a notification unless the owner is already handling CHLD');
          if (!monitor) assert.equal(saved.childSignals, 0);
          execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
          execution.deliverSignal('CONT', event.task); execution.deliverSignal('CONT', event.task);
          const continued = JSON.parse(execution.snapshot()) as Snapshot;
          assert.equal(continued.childSignals, saved.childSignals, 'CONT must not create another child notification');
          assert.equal(continued.tasks[event.task!]!.stopped, undefined);
        }
        execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished');
      const children = pipeline ? 2 : 1;
      assert.equal(stops, children); assert.equal(effects, children);
      // The remaining child transitions occur while this handler runs.
      assert.deepEqual(rows, [['child']]);
      assert.equal(execution.result.exitCode, 7);
    } finally { await fs.destroy(); }
  });

for (const action of ['bg', 'echo terminate']) test(`stopped-child handler preserves wait status through ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => { effects++; return { exitCode: 7 }; } },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -m; trap 'echo child "$?"' CHLD; effect & wait "$!"; echo stopped "$?"; ${action}; wait "$!"; echo done "$?"`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'background-started') execution.deliverSignal('STOP', event.child);
      if (event.kind === 'before-dispatch' && event.args[1] === 'terminate') execution.deliverSignal('KILL', (JSON.parse(execution.snapshot()) as Snapshot).lastBackground!);
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows.filter(row => row[0] !== 'terminate'), [['child', '0'], ['stopped', '147'], ['child', '0'], ['done', action === 'bg' ? '7' : '137']]);
    assert.equal(effects, action === 'bg' ? 1 : 0);
  } finally { await fs.destroy(); }
});

for (const monitor of [false, true]) test(`a child's stop targets the suspended parent's job-control setting: ${monitor}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => ({ exitCode: 0 }) },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `${monitor ? 'set -m;' : ''} trap 'echo outer' CHLD; effect & value=$(set ${monitor ? '+m' : '-m'}; trap 'echo inner' CHLD; echo ready); wait`;
  let execution = new DurableExecution(source, { fs, commands }), child = '', stopped = false, queued = false;
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'background-started' && !child) { child = event.child; execution.deliverSignal('STOP', child); }
      if (event.kind === 'signal' && event.action === 'stop') stopped = true;
      if (event.kind === 'before-dispatch' && event.args[1] === 'ready') {
        assert.equal(stopped, true);
        execution.deliverSignal('CONT', child); execution.deliverSignal('STOP', child); queued = true;
      }
      if (queued && event.kind === 'signal' && event.action === 'stop' && event.task === child) {
        const saved = JSON.parse(execution.snapshot()) as Snapshot;
        const owner = saved.frames.find(frame => frame.kind === 'substitution' && frame.saved);
        assert.ok(owner?.kind === 'substitution' && owner.saved);
        assert.equal(owner.saved.childSignals, monitor ? 1 : 0); assert.equal(saved.childSignals, 0);
        execution.deliverSignal('CONT', child);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(queued, true);
    assert.equal(rows.filter(row => row[0] === 'inner').length, 0);
    assert.equal(rows.filter(row => row[0] === 'outer').length, monitor ? 3 : 1);
  } finally { await fs.destroy(); }
});

for (const action of [':', "''"]) test(`caught or ignored stop signals do not notify CHLD: ${action}`, async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [];
  const commands = new CommandRegistry([{ name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } }]);
  const source = `set -m; trap 'echo child' CHLD; { trap ${action} TSTP; echo ready; } & wait`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 400 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[1] === 'ready') execution.deliverSignal('TSTP', event.task);
      assert.ok(event.kind !== 'signal' || event.action !== 'stop');
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(rows, [['ready'], ['child']]);
  } finally { await fs.destroy(); }
});

test('stops of children created inside a CHLD handler do not recursively notify it', async () => {
  const fs = createMemoryFuseFileSystem(), rows: string[][] = [], stopped = new Set<string>();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } },
    { name: 'echo', execute: context => { rows.push([...context.args]); return { exitCode: 0 }; } },
  ]);
  const source = `set -m; trap 'echo child; effect & wait' CHLD; : & wait`;
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let step = 0; step < 500 && execution.executionState !== 'finished'; step++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && event.args[0] === 'effect' && !stopped.has(event.task!)) {
        stopped.add(event.task!); execution.deliverSignal('STOP', event.task);
      }
      if (event.kind === 'signal' && event.action === 'stop') {
        assert.equal((JSON.parse(execution.snapshot()) as Snapshot).childSignals, 0);
        execution.deliverSignal('CONT', event.task);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(stopped.size, 1); assert.equal(effects, 1);
    assert.deepEqual(rows, [['child']]);
  } finally { await fs.destroy(); }
});

test('pausing before a stopped-child handler restores its effect once and retains budgets', async () => {
  const fs = createMemoryFuseFileSystem(), abort = new AbortController();
  let effects = 0, child = '';
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { effects++; return { exitCode: 0 }; } }]);
  const source = `set -m; trap effect CHLD; : & wait`;
  const execution = new DurableExecution(source, { fs, commands, signal: abort.signal, limits: { maxCommands: 8 } });
  const paused = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
    if (event.kind === 'trap-enter' && event.signal === 'CHLD') { paused.resolve(); return 'pause'; }
  } });
  const completed = running.then(() => { paused.resolve(); }, () => { paused.resolve(); });
  try {
    await paused.promise; await execution.pause();
    assert.equal(execution.executionState, 'paused'); assert.equal(effects, 0);
    const snapshot = execution.snapshot(); abort.abort(); await completed;
    const restored = DurableExecution.restore(source, snapshot, { fs, commands, limits: { maxCommands: 1000 } });
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).limits.maxCommands, 8);
    restored.deliverSignal('CONT', child); await restored.run();
    // The child completes inside the restored handler, which suppresses another notification.
    assert.equal(effects, 1); assert.equal(restored.result.exitCode, 0);
  } finally { abort.abort(); await completed; await fs.destroy(); }
});
