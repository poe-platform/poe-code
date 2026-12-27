import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

for (const pipeline of [false, true]) for (const signal of ['TERM', 'KILL'] as const) test('foreground cancellation reaches orphaned group members: ' + pipeline + '/' + signal, async () => {
  const fs = createMemoryFuseFileSystem(), releases: (() => void)[] = [];
  let calls = 0, aborted = 0, sent = false, observed = -1;
  const commands = new CommandRegistry(['gate'].map(name => ({ name, execute: async context => {
    calls++; const release = Promise.withResolvers<void>(); releases.push(release.resolve);
    context.signal!.addEventListener('abort', () => { aborted++; release.resolve(); }, { once: true });
    await release.promise; return { exitCode: 7 };
  } })));
  const source = 'outer(){ nested(){ gate & :; }; nested & while :; do :; done; }; set -m; outer' + (pipeline ? ' | outer' : '') + ' & fg';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 1200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), saved = JSON.parse(execution.snapshot()) as Snapshot;
      if (!sent && saved.frames.some(frame => frame.kind === 'fg' && frame.phase === 'wait') && calls === (pipeline ? 2 : 1) &&
        Object.values(saved.tasks).filter(task => task.parent !== '0' && !saved.tasks[task.parent]).length === (pipeline ? 2 : 1)) {
        sent = true; execution.deliverSignal(signal, '0');
      }
      if (event.kind === 'foreground-finished' || event.kind === 'finished') { observed = aborted; for (const release of releases) release(); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(sent, true); assert.equal(execution.executionState, 'finished');
    assert.equal(observed, pipeline ? 2 : 1); assert.equal(calls, pipeline ? 2 : 1);
    assert.equal(execution.result.exitCode, signal === 'KILL' ? 137 : 143);
  } finally { for (const release of releases) release(); await fs.destroy(); }
});

test('bg continues orphaned members of the selected process group', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>();
  let calls = 0, target = '', continued = false, observed = false;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { calls++; await release.promise; return { exitCode: 0 }; } },
    { name: 'record', execute: () => ({ exitCode: 0 }) },
  ]);
  const source = 'outer(){ nested(){ gate & :; }; nested & while :; do :; done; }; set -m; outer & wait "$!"; bg; record';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 900 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), saved = JSON.parse(execution.snapshot()) as Snapshot;
      const orphan = Object.entries(saved.tasks).find(([, task]) => task.parent !== '0' && !saved.tasks[task.parent]);
      if (!target && calls === 1 && orphan) {
        target = orphan[0]; execution.deliverSignal('STOP', target); execution.deliverSignal('STOP', '3');
      }
      if (event.kind === 'signal' && event.signal === 'CONT' && event.task === target) continued = true;
      if (event.kind === 'before-dispatch' && event.args[0] === 'record') {
        observed = continued; execution.deliverSignal('KILL', '3'); execution.deliverSignal('CONT', target); release.resolve();
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(observed, true); assert.equal(calls, 1);
  } finally { release.resolve(); await fs.destroy(); }
});

test('restore rejects forged process-group membership', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'gate', execute: async () => { await release.promise; return { exitCode: 0 }; } }]);
  const source = 'set -m; gate | gate & gate & wait';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200; count++) {
      await execution.step();
      const saved = JSON.parse(execution.snapshot()) as Snapshot;
      if (Object.keys(saved.tasks).length !== 4) continue;
      for (const id of Object.keys(saved.tasks)) for (const group of ['0', '999', 'bogus', null]) {
        const invalid = structuredClone(saved), task = invalid.tasks[id]!;
        const frame = task.frames[task.scope]; assert.ok(frame?.kind === 'pipeline' || frame?.kind === 'background');
        Object.assign(frame, { group });
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i, id + '/' + group);
      }
      release.resolve(); await execution.run(); return;
    }
    assert.fail('Missing group checkpoint');
  } finally { release.resolve(); await fs.destroy(); }
});

test('foreground cancellation preserves an orphan in an independent process group', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>();
  let calls = 0, aborted = false, sent = false, drained = false;
  const commands = new CommandRegistry([{ name: 'gate', execute: async context => {
    calls++; context.signal!.addEventListener('abort', () => { aborted = true; release.resolve(); }, { once: true });
    await release.promise; return { exitCode: 0 };
  } }]);
  const source = 'outer(){ nested(){ set -m; gate & :; }; nested & while :; do :; done; }; set -m; outer & fg';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 700 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), saved = JSON.parse(execution.snapshot()) as Snapshot;
      if (!sent && calls === 1 && Object.values(saved.tasks).some(task => task.parent !== '0' && !saved.tasks[task.parent])) {
        sent = true; execution.deliverSignal('KILL', '0');
      }
      if (event.kind === 'foreground-finished') { drained = true; assert.equal(aborted, false); release.resolve(); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(drained, true); assert.equal(aborted, false); assert.equal(calls, 1);
  } finally { release.resolve(); await fs.destroy(); }
});
