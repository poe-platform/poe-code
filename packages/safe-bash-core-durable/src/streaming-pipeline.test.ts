import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type InvocationBinding } from './index.js';
import type { Snapshot } from './machine.js';

test('independent executions can share invocation storage without replacing each other', async () => {
  const fs = createMemoryFuseFileSystem();
  const invocations = new Map<string, InvocationBinding>();
  const release = Promise.withResolvers<void>();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'hold', execute: async () => { calls++; await release.promise; return { exitCode: 0 }; } }]);
  const source = 'hold | :';
  const first = new DurableExecution(source, { commands, fs, invocations });
  const second = new DurableExecution(source, { commands, fs, invocations });
  try {
    for (const execution of [first, second]) {
      for (let count = 0; count < 20; count++) if ((await execution.step()).kind === 'command-started') break;
    }
    assert.equal(invocations.size, 2);
    const restored = DurableExecution.restore(source, first.snapshot(), { commands, fs, invocations, fileOpenings: first.fileOpenings, predicateChecks: first.predicateChecks, directoryChecks: first.directoryChecks, descriptorResolutions: first.descriptorResolutions, globStats: first.globStats, directoryOpenings: first.directoryOpenings });
    release.resolve(); await Promise.all([restored.run(), second.run()]);
    assert.equal(calls, 2); assert.equal(invocations.size, 0);
  } finally { release.resolve(); await fs.destroy(); }
});

test('partial shell writes retain their dynamic source identity across restore and interleaved tasks', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  const body = 'missing', source = `eval '${body}' |& copy`;
  let execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 2 } });
  try {
    let writes = 0;
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-shell-write' || event.kind === 'after-shell-write') { assert.equal(event.source, body); writes++; }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.ok(writes > 2);
  } finally { await fs.destroy(); }
});

test('pipeline resources reject zero capacity and stage exhaustion before launching commands', async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const commands = new CommandRegistry([{ name: 'record', execute: () => { calls++; return { exitCode: 0 }; } }]);
  try {
    for (const limits of [{ maxPipelineBytes: 0 }, { maxTasks: 1 }]) {
      const execution = new DurableExecution('record | record', { commands, fs, limits });
      await assert.rejects(execution.run(), /pipeline|task/i);
      assert.equal(calls, 0);
    }
  } finally { await fs.destroy(); }
});

test('queued command IO limits remain fatal when the handler catches admission failure', async () => {
  const fs = createMemoryFuseFileSystem();
  let writes = 0;
  const commands = new CommandRegistry([{ name: 'produce', execute: async context => {
    try { await context.stdout.write(new Uint8Array(5)); } catch { writes++; }
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('produce | :', { commands, fs, limits: { maxPendingBytes: 4 } });
    await assert.rejects(execution.run(), /pending command IO limit|invocation failed/i);
    assert.equal(writes, 1);
    assert.equal(execution.result.stdout.length, 0);
    assert.equal(execution.executionState, 'failed');
    assert.throws(() => execution.snapshot(), /failed/i);
  } finally { await fs.destroy(); }
});

test('a redirected writer closes its unused pipe before the host command waits for its downstream reader', async () => {
  const fs = createMemoryFuseFileSystem();
  const eof = Promise.withResolvers<void>();
  const commands = new CommandRegistry([
    { name: 'gate', execute: async () => { await eof.promise; return { exitCode: 0 }; } },
    { name: 'drain', execute: async context => { for await (const bytes of context.stdin) assert.fail(`Redirected writer leaked ${bytes.length} bytes into the pipe`); eof.resolve(); return { exitCode: 0 }; } },
  ]);
  try {
    const execution = new DurableExecution('gate >/file | drain', { commands, fs });
    await execution.run();
    assert.equal(execution.result.exitCode, 0);
    assert.equal(execution.files.size, 0);
  } finally { eof.resolve(); await fs.destroy(); }
});

test('queued shell output rejects forged completion boundaries and accounting before resuming', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } }]);
  const source = 'missing |& copy';
  const execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 2 } });
  try {
    while ((await execution.step()).kind !== 'before-shell-write') { /* Reach pending shell output. */ }
    const snapshot = execution.snapshot();
    for (const mutation of ['boundary', 'offset', 'bytes', 'operations', 'shared-limits'] as const) {
      const state = JSON.parse(snapshot) as Snapshot;
      const task = Object.values(state.tasks).find(task => task.writes.length)!;
      if (mutation === 'boundary') task.boundary = { kind: 'finished', sequence: state.sequence, exitCode: 0, source };
      else if (mutation === 'offset') task.writes[0]!.offset = task.writes[0]!.bytes.length + 1;
      else if (mutation === 'bytes') state.pendingBytes--;
      else if (mutation === 'operations') state.pendingOperations--;
      else Object.assign(task, { limits: { ...state.limits, maxCommands: 9999 } });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(state), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /snapshot/i, mutation);
    }
    await execution.run();
  } finally { await fs.destroy(); }
});

test('missing and stale invocation bindings reject before transferring a running producer', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { effects++; await context.stdout.write(Uint8Array.from([1, 2, 3, 4])); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'produce | copy';
  const execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 1 } });
  try {
    while ((await execution.step()).kind !== 'command-started') { /* Reach the first live host call. */ }
    const snapshot = execution.snapshot();
    assert.throws(() => DurableExecution.restore(source, snapshot, { commands, fs }), /invocation/i);
    while ((await execution.step()).kind !== 'after-command-write') { /* Commit part of the producer write. */ }
    assert.throws(() => DurableExecution.restore(source, snapshot, { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /invocation/i);
    await execution.run();
    assert.equal(effects, 1);
    assert.deepEqual([...execution.result.stdout], [1, 2, 3, 4]);
  } finally { await fs.destroy(); }
});

test('a live pause transfers blocked calls and aborting the old run does not cancel the new owner', async () => {
  const fs = createMemoryFuseFileSystem();
  const ready = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const controller = new AbortController();
  let calls = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { calls++; ready.resolve(); await finish.promise; await context.stdout.write(Uint8Array.of(65)); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { calls++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'produce | copy';
  const execution = new DurableExecution(source, { commands, fs, signal: controller.signal });
  const running = execution.run();
  const stopped = assert.rejects(running, reason => reason === controller.signal.reason);
  try {
    await ready.promise; await execution.pause();
    const restored = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    controller.abort(); await stopped;
    assert.throws(() => execution.snapshot(), /failed|transferred/i);
    finish.resolve(); await restored.run();
    assert.equal(calls, 2);
    assert.equal(new TextDecoder().decode(restored.result.stdout), 'A');
    assert.equal(restored.invocations.size, 0);
  } finally { finish.resolve(); controller.abort(); await fs.destroy(); }
});

test('uncaught EPIPE terminates only its producer and contributes SIGPIPE to pipefail', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { for (let index = 0; index < 100; index++) await context.stdout.write(Uint8Array.of(65)); return { exitCode: 0 }; } },
  ]);
  try {
    const execution = new DurableExecution('set -o pipefail; produce | :', { commands, fs, limits: { maxPipelineBytes: 1 } });
    await execution.run();
    assert.equal(execution.result.exitCode, 141);
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

test('shell diagnostics obey pipe backpressure and restore without repeating the failed command', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'copy', execute: async context => {
    for await (const bytes of context.stdin) await context.stdout.write(bytes);
    return { exitCode: 0 };
  } }]);
  const source = 'missing |& copy';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 2 } });
  try {
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'missing: command not found\n');
    assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('streaming stages transfer live invocations across every JSON checkpoint without repeating effects', async () => {
  const fs = createMemoryFuseFileSystem();
  let effects = 0;
  const commands = new CommandRegistry([
    { name: 'produce', execute: async context => { effects++; await context.stdout.write(new TextEncoder().encode('abcdefghijk')); return { exitCode: 0 }; } },
    { name: 'copy', execute: async context => { effects++; for await (const bytes of context.stdin) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'produce | copy | copy';
  let execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 4 } });
  try {
    let boundaries = 0;
    while (execution.executionState !== 'finished') {
      assert.ok(++boundaries < 200);
      await execution.step();
      const snapshot = execution.snapshot();
      const state = JSON.parse(snapshot) as Snapshot;
      assert.ok(Object.values(state.pipes).every(pipe => pipe.bytes.length <= 4));
      execution = DurableExecution.restore(source, snapshot, { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(effects, 3);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'abcdefghijk');
    assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});

test('streaming yes and head close the producer with SIGPIPE without filling the lifetime output quota', async () => {
  const fs = createMemoryFuseFileSystem();
  let producers = 0, consumers = 0;
  const commands = new CommandRegistry([
    { name: 'yes', execute: async context => {
      producers++;
      try {
        for (let count = 0; count < 100; count++) await context.stdout.write(new TextEncoder().encode('y\n'));
      } catch (reason) {
        if (reason instanceof FsError && reason.code === 'EPIPE') return { exitCode: 141 };
        throw reason;
      }
      throw new Error('Producer was not stopped after its reader exited');
    } },
    { name: 'head', execute: async context => {
      consumers++;
      for await (const bytes of context.stdin) {
        const newline = bytes.indexOf(10);
        await context.stdout.write(newline < 0 ? bytes : bytes.subarray(0, newline + 1));
        if (newline >= 0) break;
      }
      return { exitCode: 0 };
    } },
  ]);
  try {
    for (const pipefail of [false, true]) {
      producers = 0; consumers = 0;
      const source = (pipefail ? 'set -o pipefail; ' : '') + 'yes | head -1';
      const execution = new DurableExecution(source, { commands, fs, limits: { maxPipelineBytes: 4, maxOutputBytes: 64 } });
      await execution.run();
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, pipefail ? 141 : 0);
      assert.equal(new TextDecoder().decode(execution.result.stdout), 'y\n');
      assert.equal(execution.result.stderr.length, 0); assert.equal(execution.files.size, 0);
      assert.equal(producers, 1); assert.equal(consumers, 1);
    }
  } finally { await fs.destroy(); }
});
