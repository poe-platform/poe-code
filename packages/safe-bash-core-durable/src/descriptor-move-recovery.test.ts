import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, renameFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('a live pause retains prepared move operands and transfers the same file after pathname replacement', async () => {
  const fs = createMemoryFuseFileSystem(); let selections = 0, effects = 0;
  const commands = new CommandRegistry([
    { name: 'number', execute: async context => { selections++; await context.stdout.write(new Uint8Array([51])); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new Uint8Array([88])); return { exitCode: 0 }; } },
  ]);
  const controller = new AbortController(), stopped = new Error('Old host stopped after transfer');
  const source = '{ emit >&4; } 3>file 4>&$(number)-', execution = new DurableExecution(source, { fs, commands, signal: controller.signal });
  const reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => {
    if (event.kind === 'before-redirection' && event.fd === 4) { reached.resolve(); return 'pause'; }
  } });
  try {
    await reached.promise; await execution.pause();
    assert.equal(selections, 1); assert.equal(effects, 0); assert.equal(execution.files.size, 1);
    const checkpoint = execution.snapshot();
    await renameFusePath(fs, '/file', '/moved'); await writeFuseFile(fs, '/file', new TextEncoder().encode('replacement'));
    const resumed = DurableExecution.restore(source, checkpoint, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    controller.abort(stopped); await assert.rejects(running, error => error === stopped);
    assert.equal((await resumed.run()).exitCode, 0); assert.equal(selections, 1); assert.equal(effects, 1);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'X');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'replacement'); assert.equal(resumed.files.size, 0);
  } finally { controller.abort(stopped); await running.catch(() => {}); await fs.destroy(); }
});

test('descriptor undo history rejects corrupt and impossible descriptor backup entries before transfer', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const source = ': 3>file 4>&3-';
  try {
    const execution = new DurableExecution(source, { fs, commands });
    for (let count = 0; count < 100; count++) if ((await execution.step()).kind === 'before-redirection') break;
    const checkpoint = execution.snapshot();
    for (const undo of [[{ fd: 3, backup: null }], [{ fd: -1, backup: null }], [{ fd: 3, backup: 3 }], [{ fd: 3, backup: '10' }], null]) {
      const state = JSON.parse(checkpoint) as Snapshot;
      const frame = state.frames.find(frame => frame.kind === 'redirect')!; Object.assign(frame, { undo });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands }), /snapshot/i);
    }
    const resumed = DurableExecution.restore(source, checkpoint, { fs, commands });
    assert.equal((await resumed.run()).exitCode, 0); assert.equal(resumed.files.size, 0);
  } finally { await fs.destroy(); }
});

test('pipeline moves preserve streaming endpoints, early reader closure and invocation ownership', async () => {
  const fs = createMemoryFuseFileSystem(); let producers = 0, consumers = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => {
      producers++; for (;;) await context.stdout.write(new Uint8Array([120, 10]));
    } },
    { name: 'consume', execute: async context => {
      consumers++; for await (const bytes of context.stdin) { await context.stdout.write(bytes); break; } return { exitCode: 0 };
    } },
  ]);
  const source = 'set -o pipefail; produce 3>&1- 1>&3 | consume 3<&0- 0<&3';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 600 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 141);
    assert.deepEqual([...execution.result.stdout], [120, 10]); assert.equal(producers, 1); assert.equal(consumers, 1);
  } finally { await fs.destroy(); }
});

test('signals can close the selected move source without replaying the operand substitution', async () => {
  const fs = createMemoryFuseFileSystem(); let selections = 0, effects = 0, delivered = false;
  const commands = new CommandRegistry([
    { name: 'number', execute: async context => { selections++; await context.stdout.write(new Uint8Array([51])); return { exitCode: 0 }; } },
    { name: 'emit', execute: () => { effects++; return { exitCode: 0 }; } },
  ]);
  const source = "trap ': 5>&3-' USR1; { emit >&4; } 3>file 4>&$(number)-";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (!delivered && event.kind === 'before-redirection' && event.fd === 4) { delivered = true; execution.deliverSignal('USR1'); }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
    assert.ok(delivered); assert.equal(selections, 1); assert.equal(effects, 0); assert.equal(execution.files.size, 0);
    assert.equal((await readFuseFile(fs, '/file')).length, 0);
  } finally { await fs.destroy(); }
});

test('EXIT unwinding retains a moved file until its handler completes exactly once', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([{ name: 'emit', execute: async context => {
    effects++; await context.stdout.write(new Uint8Array([116])); return { exitCode: 0 };
  } }]);
  const source = "trap 'emit >&4' EXIT; { exit 7; } 3>file 4>&3-";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 7);
    assert.equal(effects, 1); assert.equal(execution.files.size, 0); assert.deepEqual([...await readFuseFile(fs, '/file')], [116]);
  } finally { await fs.destroy(); }
});
