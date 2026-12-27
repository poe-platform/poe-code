import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution } from './index.js';

for (const restore of [false, true]) test(`idle execution does not remain attached to the host signal, restore=${restore}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), controller = new AbortController();
  try {
    const initial = new DurableExecution(':', { fs, commands });
    const execution = restore
      ? DurableExecution.restore(':', initial.snapshot(), { fs, commands, signal: controller.signal, fileOpenings: initial.fileOpenings, predicateChecks: initial.predicateChecks, directoryChecks: initial.directoryChecks, descriptorResolutions: initial.descriptorResolutions, globStats: initial.globStats, directoryOpenings: initial.directoryOpenings })
      : new DurableExecution(':', { fs, commands, signal: controller.signal });
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    await execution.step();
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
    await execution.run();
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  } finally { await fs.destroy(); }
});

for (const prepared of [false, true]) test(`rejected restore releases its host signal, prepared=${prepared}`, async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry([{ name: 'record', execute: () => ({ exitCode: 0 }) }]);
  const controller = new AbortController();
  try {
    const execution = new DurableExecution('record', { fs, commands });
    while ((await execution.step()).kind !== 'before-invocation') {}
    assert.throws(() => DurableExecution.restore('record', prepared ? execution.snapshot() : '{}', {
      fs, commands: new CommandRegistry(), signal: controller.signal,
    }), prepared ? /prepared invocation/ : /snapshot/i);
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  } finally { await fs.destroy(); }
});

for (const failure of ['budget', 'command', 'observer'] as const) test(`failed ${failure} execution releases its host signal`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('host failure');
  const commands = new CommandRegistry([{ name: 'fail', execute: () => { throw reason; } }]);
  const execution = new DurableExecution(failure === 'command' ? 'fail' : ':', {
    fs, commands, signal: controller.signal, ...(failure === 'budget' ? { limits: { maxCommands: 0 } } : {}),
  });
  try {
    await assert.rejects(execution.run(failure === 'observer' ? { onBoundary: () => { throw reason; } } : {}),
      failure === 'budget' ? /Command limit/ : error => error === reason);
    assert.equal(execution.executionState, 'failed');
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  } finally { await fs.destroy(); }
});

test('a paused run still responds to host cancellation between scheduler steps', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), commands = new CommandRegistry();
  const execution = new DurableExecution(':; :', { fs, commands, signal: controller.signal });
  const reached = Promise.withResolvers<void>(), reason = new Error('cancelled while paused');
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-command') { reached.resolve(); return 'pause'; }
  } });
  const failed = assert.rejects(running, error => error === reason);
  try {
    await reached.promise; await execution.pause();
    assert.equal(execution.executionState, 'paused');
    controller.abort(reason);
    await failed;
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  } finally { controller.abort(reason); await failed; await fs.destroy(); }
});

test('a waiting scheduler step responds to host cancellation and releases its listener', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), reason = new Error('cancelled while waiting');
  const commands = new CommandRegistry([{ name: 'wait-host', execute: context => new Promise(resolve => {
    context.signal.addEventListener('abort', () => resolve({ exitCode: 143 }), { once: true });
  }) }]);
  const execution = new DurableExecution('wait-host', { fs, commands, signal: controller.signal });
  try {
    while ((await execution.step()).kind !== 'command-started') {}
    const waiting = execution.step();
    const failed = assert.rejects(waiting, error => error === reason);
    controller.abort(reason); await failed;
    assert.equal(execution.executionState, 'failed');
    assert.equal(getEventListeners(controller.signal, 'abort').length, 0);
  } finally { controller.abort(reason); await fs.destroy(); }
});
