import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

test('mutating an observed command event cannot finish a running script', async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 7 }; } }]);
  const execution = new DurableExecution('effect; effect', { fs, commands });
  try {
    const result = await execution.run({ onBoundary: event => { event.kind = 'finished'; event.sequence = 0; } });
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 2);
    assert.equal(result.exitCode, 7);
  } finally { await fs.destroy(); }
});

test('mutating the observed final event cannot restart the run loop', async () => {
  const fs = createMemoryFuseFileSystem();
  const execution = new DurableExecution(':', { fs, commands: new CommandRegistry() });
  let finished = 0;
  try {
    const result = await execution.run({ onBoundary: event => {
      if (event.kind === 'finished') {
        if (++finished > 1) throw new Error('Final boundary was visited twice');
        Object.assign(event, { kind: 'waiting' });
      }
    } });
    assert.equal(result.exitCode, 0); assert.equal(finished, 1);
    assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});

test('an observer pause remains effective after its event is changed', async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const reached = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const execution = new DurableExecution('effect', { fs, commands });
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-command') { Object.assign(event, { kind: 'finished' }); reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    assert.equal(calls, 0); assert.equal(execution.executionState, 'paused');
    assert.equal(JSON.parse(execution.snapshot()).commands, 0);
    execution.resume(); await running;
    assert.equal(calls, 1); assert.equal(execution.executionState, 'finished');
  } finally { await fs.destroy(); }
});
