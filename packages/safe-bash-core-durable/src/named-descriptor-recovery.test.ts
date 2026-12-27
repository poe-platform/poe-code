import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { readFuseFile, renameFusePath, writeFuseFile } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution } from './index.js';
import type { Snapshot } from './machine.js';

test('a descriptor subscript pauses after acquisition and resumes against the retained inode exactly once', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let indices = 0, effects = 0;
  const commands = new CommandRegistry([
    { name: 'index', execute: async context => { indices++; await context.stdout.write(new Uint8Array([50])); return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new Uint8Array([88])); return { exitCode: 0 }; } },
  ]);
  const source = ': {fds[$(index)]}>file; emit >&"${fds[2]}"';
  const execution = new DurableExecution(source, { fs, commands, signal: controller.signal }), reached = Promise.withResolvers<void>();
  const running = execution.run({ onBoundary: event => { if (event.kind === 'before-descriptor-variable') { reached.resolve(); return 'pause'; } } });
  try {
    await reached.promise; await execution.pause();
    assert.equal(indices, 0); assert.equal(effects, 0); assert.equal(execution.files.size, 1);
    const checkpoint = execution.snapshot();
    await renameFusePath(fs, '/file', '/moved'); await writeFuseFile(fs, '/file', new TextEncoder().encode('replacement'));
    let restored = DurableExecution.restore(source, checkpoint, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    const stopped = new Error('old host stopped'); controller.abort(stopped); await assert.rejects(running, error => error === stopped);
    for (let count = 0; count < 250 && restored.executionState !== 'finished'; count++) {
      await restored.step(); restored = DurableExecution.restore(source, restored.snapshot(), { fs, commands, files: restored.files, fileOpenings: restored.fileOpenings, predicateChecks: restored.predicateChecks, directoryChecks: restored.directoryChecks, descriptorResolutions: restored.descriptorResolutions, globStats: restored.globStats, directoryOpenings: restored.directoryOpenings, invocations: restored.invocations });
    }
    assert.equal(restored.executionState, 'finished'); assert.equal(restored.result.exitCode, 0);
    assert.equal(indices, 1); assert.equal(effects, 1); assert.equal(restored.files.size, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'X');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'replacement');
  } finally { controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('the final persistent handle is released once after its before-close snapshot', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry();
  const release = fs.release.bind(fs); let releases = 0, closes = 0;
  fs.release = async (...args) => { releases++; await release(...args); };
  const source = ': {fd}>file; : {alias}>&"$fd"';
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-close') {
        closes++; assert.equal(releases, 0); assert.equal(execution.files.size, 1);
        assert.equal(execution.executionState, 'paused');
        const state = JSON.parse(execution.snapshot()) as Snapshot;
        assert.equal(state.frames.length, 0); assert.equal(state.closing, event.binding);
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(closes, 1); assert.equal(releases, 1); assert.equal(execution.files.size, 0);
  } finally { await fs.destroy(); }
});

test('retained ownership rejects forged owners and closing a descriptor that remains reachable', async () => {
  const fs = createMemoryFuseFileSystem(), commands = new CommandRegistry(), source = ': {fd}>file; :';
  const execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 100; count++) {
      await execution.step();
      if ((JSON.parse(execution.snapshot()) as Snapshot).retained.length) break;
    }
    const checkpoint = execution.snapshot(), original = JSON.parse(checkpoint) as Snapshot;
    assert.equal(original.retained.length, 1);
    for (const mutation of ['missing', 'duplicate', 'wrong-kind', 'closing-live', 'closing-missing', 'option', 'missing-fd']) {
      const state = JSON.parse(checkpoint) as Snapshot;
      if (mutation === 'missing') state.retained = [];
      else if (mutation === 'duplicate') state.retained.push(state.retained[0]!);
      else if (mutation === 'wrong-kind') state.retained[0] = 'stdout';
      else if (mutation === 'closing-live') state.closing = state.retained[0]!;
      else if (mutation === 'closing-missing') state.closing = 'absent';
      else if (mutation === 'option') Object.assign(state, { varredir_close: null });
      else state.fds['10'] = 'absent';
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i, mutation);
    }
    const restored = DurableExecution.restore(source, checkpoint, { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    assert.equal((await restored.run()).exitCode, 0); assert.equal(restored.files.size, 0);
  } finally { await fs.destroy(); }
});

test('successive child scopes release escaped file aliases before the next command', async () => {
  const fs = createMemoryFuseFileSystem(); let checks = 0, releases = 0;
  const release = fs.release.bind(fs);
  fs.release = async (...args) => { releases++; await release(...args); };
  const source = 'for i in 1 2 3 4 5 6 7 8; do ( { : {fd}>&3; } 3>file; : {alias}>&"$fd"; ); probe; done';
  const commands = new CommandRegistry([{ name: 'probe', execute: () => {
    checks++; assert.equal(execution.files.size, 0); assert.equal(releases, checks); return { exitCode: 0 };
  } }]);
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 1500 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0); assert.equal(checks, 8); assert.equal(releases, 8);
  } finally { await fs.destroy(); }
});

test('a pipeline child keeps its borrowed file when a parent signal closes the last parent alias', async () => {
  const fs = createMemoryFuseFileSystem(), gate = Promise.withResolvers<void>();
  let started = false, signalled = false, effects = 0;
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { started = true; await gate.promise; return { exitCode: 0 }; } },
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(new Uint8Array([88])); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = "trap ': 5>&10-' USR1; : {fd}>file; { gate; emit >&10; } | copy";
  let execution = new DurableExecution(source, { fs, commands });
  try {
    for (let count = 0; count < 500 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (started && !signalled) { signalled = true; execution.deliverSignal('USR1', '0'); }
      if (event.kind === 'trap-leave') {
        assert.equal((JSON.parse(execution.snapshot()) as Snapshot).fds['10'], undefined);
        assert.equal(execution.files.size, 1); assert.equal(effects, 0); gate.resolve();
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 0);
    assert.ok(signalled); assert.equal(effects, 1); assert.equal(execution.files.size, 0);
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/file')), 'X');
  } finally { gate.resolve(); await fs.destroy(); }
});

test('named aliases keep streaming pipe readers alive only until their stage completes', async () => {
  const fs = createMemoryFuseFileSystem(); let producers = 0, consumers = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { producers++; for (;;) await context.stdout.write(new Uint8Array([120, 10])); } },
    { name: 'head', execute: async context => { consumers++; for await (const bytes of context.stdin) { await context.stdout.write(bytes); break; } return { exitCode: 0 }; } },
  ]);
  const source = 'set -o pipefail; produce | { : {fd}<&0; head <&"$fd"; }';
  let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 400 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 141);
    assert.equal(producers, 1); assert.equal(consumers, 1); assert.deepEqual([...execution.result.stdout], [120, 10]);
  } finally { await fs.destroy(); }
});
