import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('stopped jobs remain listed and changed-state output records continuation once', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>();
  let child = '', calls = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { calls++; await release.promise; return { exitCode: 0 }; } },
    { name: 'resume', execute: () => { execution.deliverSignal('CONT', child); return { exitCode: 0 }; } },
    { name: 'release', execute: () => { release.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'gate & jobs -s; jobs -r; jobs -n; resume; jobs -n; jobs -r; release; wait';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
      if (event.kind === 'signal' && event.signal === 'STOP') {
        const saved = JSON.parse(execution.snapshot()) as Snapshot;
        for (const stopped of [undefined, { signal: 'TERM', sequence: saved.sequence }, { signal: 'STOP', sequence: saved.sequence + 1 }]) {
          const invalid = structuredClone(saved); Object.assign(invalid.jobs[0]!, { stopped });
          assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
        }
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Stopped                 gate\n[1]+  Running                 gate &\n[1]+  Running                 gate &\n');
    assert.equal(execution.result.stderr.length, 0);
  } finally { release.resolve(); await fs.destroy(); }
});

for (const left of ['stop', 'done', 'running']) test('pipeline job state combines stopped and ' + left + ' stages', async () => {
  const fs = createMemoryFuseFileSystem(), ready = Promise.withResolvers<void>(), release = Promise.withResolvers<void>();
  const stopped: string[] = [];
  const commands = new CommandRegistry([
    { name: 'left', execute: async () => { if (left !== 'done') await release.promise; return { exitCode: left === 'done' ? 7 : 0 }; } },
    { name: 'right', execute: async () => { await release.promise; return { exitCode: 0 }; } },
    { name: 'barrier', execute: async () => { await ready.promise; return { exitCode: 0 }; } },
    { name: 'resume', execute: () => { for (const id of stopped) execution.deliverSignal('CONT', id); release.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'left | right & barrier; jobs -l; jobs -s; jobs -r; resume; wait';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-dispatch' && (event.args[0] === 'right' || event.args[0] === 'left' && left === 'stop')) execution.deliverSignal('STOP', event.task);
      if (event.kind === 'signal' && event.signal === 'STOP') { stopped.push(event.task!); if (stopped.length === (left === 'stop' ? 2 : 1)) ready.resolve(); }
      if (event.kind === 'signal' && event.signal === 'STOP') {
        const invalid = JSON.parse(execution.snapshot()) as Snapshot;
        delete invalid.jobs[0]!.processes!.find(process => process.id === event.task)!.stopped;
        assert.throws(() => DurableExecution.restore(source, JSON.stringify(invalid), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid/);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    const expected = left === 'running'
      ? '[1]+ 4 Running                 left\n     5 Running                 | right &\n[1]+  Running                 left | right &\n'
      : left === 'done'
        ? '[1]+ 4 Exit 7                  left\n     5 Stopped (signal)        | right\n[1]+  Stopped                 left | right\n'
        : '[1]+ 4 Stopped (signal)        left\n     5                       | right\n[1]+  Stopped                 left | right\n';
    assert.equal(new TextDecoder().decode(execution.result.stdout), expected); assert.equal(execution.result.stderr.length, 0);
  } finally { ready.resolve(); release.resolve(); await fs.destroy(); }
});

test('a stopped job keeps the current marker when a later running job starts', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>();
  let stopped = '';
  const commands = new CommandRegistry([
    ...['first', 'second'].map(name => ({ name, execute: async () => { await release.promise; return { exitCode: 0 }; } })),
    { name: 'resume', execute: () => { execution.deliverSignal('CONT', stopped); release.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'first & second & jobs; resume; wait';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!stopped && event.kind === 'background-started') { stopped = event.child; execution.deliverSignal('STOP', stopped); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Stopped                 first\n[2]-  Running                 second &\n');
  } finally { release.resolve(); await fs.destroy(); }
});

test('a substitution inherits stopped observations without retiring the owning job', async () => {
  const fs = createMemoryFuseFileSystem(), release = Promise.withResolvers<void>(), rows: string[] = [];
  let child = '';
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await release.promise; return { exitCode: 0 }; } },
    { name: 'show', execute: context => { rows.push(String(context.args[0])); return { exitCode: 0 }; } },
    { name: 'resume', execute: () => { execution.deliverSignal('CONT', child); release.resolve(); return { exitCode: 0 }; } },
  ]);
  const source = 'gate & saved=$(jobs -s; wait %1; jobs -s); show "$saved"; jobs -s; resume; wait';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'background-started') { child = event.child; execution.deliverSignal('STOP', child); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.deepEqual(rows, ['[1]+  Stopped                 gate']);
    assert.equal(new TextDecoder().decode(execution.result.stdout), '[1]+  Stopped                 gate\n');
  } finally { release.resolve(); await fs.destroy(); }
});
