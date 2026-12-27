import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { CommandRegistry, DurableExecution, type InvocationContinuation } from './index.js';
import type { Snapshot } from './machine.js';
import { writeFuseFile, readFuseFile } from 'safe-bash-contracts';

test('the invocation identity is checkpointed before the first host effect', async () => {
  const fs = createMemoryFuseFileSystem();
  let calls = 0;
  const source = 'effect | :';
  const commands = new CommandRegistry([{ name: 'effect', execute: () => { calls++; return { exitCode: 0 }; } }]);
  const original = new DurableExecution(source, { commands, fs });
  try {
    let id: string | undefined;
    for (let count = 0; count < 20 && !id; count++) {
      const event = await original.step();
      if (event.kind === 'before-invocation') id = event.invocation;
    }
    assert.equal(calls, 0); assert.ok(id);
    const restored = DurableExecution.restore(source, original.snapshot(), { invocations: original.invocations, commands, fs, fileOpenings: original.fileOpenings, predicateChecks: original.predicateChecks, directoryChecks: original.directoryChecks, descriptorResolutions: original.descriptorResolutions, globStats: original.globStats, directoryOpenings: original.directoryOpenings });
    const started: string[] = [];
    await restored.run({ onBoundary: event => { if (event.kind === 'command-started') started.push(event.invocation); } });
    assert.deepEqual(started, [id]); assert.equal(calls, 1);
    const reconciled = DurableExecution.restore(source, original.snapshot(), { invocations: original.invocations, commands, fs,
      recoveries: new Map([[id, () => ({ exitCode: 0 })]]), fileOpenings: original.fileOpenings, predicateChecks: original.predicateChecks, directoryChecks: original.directoryChecks, descriptorResolutions: original.descriptorResolutions, globStats: original.globStats, directoryOpenings: original.directoryOpenings });
    await reconciled.run();
    assert.equal(calls, 1, 'the host may reconcile a call whose outcome was not checkpointed');
  } finally { await fs.destroy(); }
});

test('commands outside pipelines expose the same durable launch and recovery boundaries', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let effects = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: async context => {
    effects++; await context.stdout.write(new TextEncoder().encode('saved')); return { exitCode: 0 };
  } }]);
  const source = 'effect';
  const original = new DurableExecution(source, { commands, fs, signal: controller.signal });
  try {
    assert.equal((await original.step()).kind, 'before-command');
    assert.equal((await original.step()).kind, 'before-dispatch');
    const before = await original.step();
    assert.equal(before.kind, 'before-invocation'); assert.equal(effects, 0);
    assert.equal((await original.step()).kind, 'command-started');
    const checkpoint = original.snapshot();
    controller.abort(); await assert.rejects(original.step());
    const execution = DurableExecution.restore(source, checkpoint, { commands, fs,
      recoveries: new Map([[before.invocation, async (_context, pending) => {
        await Promise.all(pending.map(operation => operation.result)); return { exitCode: 0 };
      }]]) });
    await execution.run();
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'saved'); assert.equal(effects, 1);
  } finally { controller.abort(); await fs.destroy(); }
});

test('a non-pipeline host call can pause while external work is outstanding', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const ready = Promise.withResolvers<void>(), finish = Promise.withResolvers<void>();
  const commands = new CommandRegistry([{ name: 'hold', execute: async context => {
    ready.resolve(); await finish.promise; await context.stdout.write(Uint8Array.of(65)); return { exitCode: 0 };
  } }]);
  const original = new DurableExecution('hold', { commands, fs, signal: controller.signal });
  const running = original.run(); void running.catch(() => {});
  try {
    await ready.promise;
    const paused = original.pause(); void paused.catch(() => {});
    await new Promise<void>(resolve => setImmediate(resolve));
    assert.equal(original.executionState, 'paused'); await paused;
    const execution = DurableExecution.restore('hold', original.snapshot(), { commands, fs, invocations: original.invocations, fileOpenings: original.fileOpenings, predicateChecks: original.predicateChecks, directoryChecks: original.directoryChecks, descriptorResolutions: original.descriptorResolutions, globStats: original.globStats, directoryOpenings: original.directoryOpenings });
    controller.abort(); await assert.rejects(running);
    finish.resolve(); await execution.run();
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'A');
  } finally { finish.resolve(); controller.abort(); await running.catch(() => {}); await fs.destroy(); }
});

test('completed invocations retain dynamic-source identity when restoration resets the scheduler', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'effect', execute: () => ({ exitCode: 0 }) }]);
  const source = 'eval "effect"';
  let execution = new DurableExecution(source, { commands, fs });
  const completed: string[] = [];
  try {
    for (let count = 0; count < 50 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'after-command') { assert.equal(typeof event.source, "string"); completed.push(event.source as string); }
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.deepEqual(completed, ['effect', source]);
  } finally { await fs.destroy(); }
});

test('original handlers and recovery continuations receive the same invocation identity', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const finish = Promise.withResolvers<void>();
  const identities: unknown[] = [];
  const commands = new CommandRegistry([{ name: 'effect', execute: async context => {
    identities.push(context.capabilities?.invocationId); await finish.promise; return { exitCode: 0 };
  } }]);
  const execution = new DurableExecution('effect', { commands, fs, signal: controller.signal });
  try {
    await execution.step(); await execution.step();
    const event = await execution.step(); assert.equal(event.kind, 'before-invocation');
    await execution.step();
    assert.equal(identities.length, 1); assert.equal(identities[0], event.invocation);
    const checkpoint = execution.snapshot(); controller.abort(); await assert.rejects(execution.step());
    const recovered = DurableExecution.restore('effect', checkpoint, { commands, fs, recoveries: new Map([[event.invocation, context => {
      identities.push(context.capabilities?.invocationId); return { exitCode: 0 };
    }]]) });
    await recovered.run(); assert.deepEqual(identities, [event.invocation, event.invocation]);
  } finally { finish.resolve(); controller.abort(); await fs.destroy(); }
});

test('fresh host capabilities continue a partial pipeline write without invoking the original command again', async () => {
  const fs = createMemoryFuseFileSystem(), recoveredFs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  let calls = 0, continuations = 0;
  const source = 'TOKEN=original produce arg | { read -N 4 value; check "$value"; }';
  const original = new DurableExecution(source, { fs, signal: controller.signal, limits: { maxPipelineBytes: 1, maxOutputBytes: 4 },
    commands: new CommandRegistry([{ name: 'produce', execute: async context => {
      calls++; await context.stdout.write(new TextEncoder().encode('abcd')); return { exitCode: 0 };
    } }]) });
  try {
    while ((await original.step()).kind !== 'after-command-write') { /* Save a partial producer write. */ }
    const checkpoint = original.snapshot(), saved = JSON.parse(checkpoint) as Snapshot;
    const frame = Object.values(saved.tasks).flatMap(task => task.frames).find(frame => frame.kind === 'simple' && frame.invocation)!;
    assert.equal(frame.kind, 'simple'); assert.ok(frame.invocation);
    const id = frame.invocation.id;
    const pending = frame.invocation.checkpoint.requests[0]!;
    assert.equal(pending.kind, 'write'); assert.equal(pending.offset, 1);
    controller.abort(); await assert.rejects(original.step());
    const commands = new CommandRegistry([
      { name: 'produce', execute: () => { calls++; assert.fail('Recovery must not call the original handler'); } },
      { name: 'check', execute: context => { assert.deepEqual(context.args, ['abcd']); return { exitCode: 0 }; } },
    ]);
    const recoveries = new Map<string, InvocationContinuation>([[id, async (context, pending) => {
      continuations++;
      await writeFuseFile(context.fs, '/recovery-proof', Uint8Array.of(42));
      assert.deepEqual(context.args, ['arg']); assert.equal(context.env.TOKEN, 'original');
      assert.equal(pending.length, 1); assert.equal(pending[0]!.request.kind, 'write');
      await pending[0]!.result;
      return { exitCode: 0 };
    }]]);
    assert.throws(() => DurableExecution.restore(source, checkpoint, { fs: recoveredFs, commands }), /invocation/i);
    const restored = DurableExecution.restore(source, checkpoint, { fs: recoveredFs, commands, recoveries });
    assert.equal(continuations, 0, 'restore validates without launching host work');
    assert.doesNotThrow(() => restored.snapshot(), 'a restored continuation can be saved before starting');
    await restored.run();
    assert.deepEqual(await readFuseFile(recoveredFs, '/recovery-proof'), Uint8Array.of(42));
    assert.equal(restored.result.exitCode, 0); assert.equal(calls, 1); assert.equal(continuations, 1);
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).outputBytes, 4);
    assert.equal(restored.invocations.size, 0);
  } finally { controller.abort(); await fs.destroy(); await recoveredFs.destroy(); }
});

test('recovered reads consume saved pipe bytes and the continuation can transfer at every later boundary', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const source = 'missing |& consume';
  let initial = 0, resumed = 0;
  const commands = new CommandRegistry([{ name: 'consume', execute: async context => {
    initial++;
    for await (const bytes of context.stdin) await context.stdout.write(bytes);
    return { exitCode: 0 };
  } }]);
  const original = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxPipelineBytes: 2 } });
  try {
    while ((await original.step()).kind !== 'before-command-read') { /* Preserve the first unread request. */ }
    const checkpoint = original.snapshot(), state = JSON.parse(checkpoint) as Snapshot;
    const frame = Object.values(state.tasks).flatMap(task => task.frames).find(frame => frame.kind === 'simple' && frame.invocation)!;
    assert.equal(frame.kind, 'simple'); assert.ok(frame.invocation);
    controller.abort(); await assert.rejects(original.step());
    const recoveries = new Map<string, InvocationContinuation>([[frame.invocation.id, async (context, pending) => {
      resumed++;
      for (const operation of pending) {
        assert.equal(operation.request.kind, 'read');
        const bytes = await operation.result;
        if (bytes instanceof Uint8Array) await context.stdout.write(bytes);
      }
      for await (const bytes of context.stdin) await context.stdout.write(bytes);
      return { exitCode: 0 };
    }]]);
    let execution = DurableExecution.restore(source, checkpoint, { commands, fs, recoveries });
    // Recovery itself can be persisted again without starting a continuation.
    execution = DurableExecution.restore(source, execution.snapshot(), { invocations: execution.invocations, commands, fs, recoveries, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step();
      execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs,
        invocations: execution.invocations, ...(execution.invocations.size ? {} : { recoveries }), fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished');
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'missing: command not found\n');
    assert.equal(initial, 1); assert.equal(resumed, 1);
  } finally { controller.abort(); await fs.destroy(); }
});

test('reconciliation of an external outcome keeps the saved command status and does no implicit retry', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const finish = Promise.withResolvers<void>();
  let effects = 0, reconciled = 0;
  const commands = new CommandRegistry([{ name: 'effect', execute: async () => { effects++; await finish.promise; return { exitCode: 0 }; } }]);
  const source = 'set -o pipefail; effect | :';
  const original = new DurableExecution(source, { commands, fs, signal: controller.signal });
  try {
    while ((await original.step()).kind !== 'command-started') { /* External work is in flight. */ }
    const checkpoint = original.snapshot(), state = JSON.parse(checkpoint) as Snapshot;
    const frame = Object.values(state.tasks).flatMap(task => task.frames).find(frame => frame.kind === 'simple' && frame.invocation)!;
    assert.equal(frame.kind, 'simple'); assert.ok(frame.invocation);
    const id = frame.invocation.id;
    const recoveries = new Map<string, InvocationContinuation>([[id, (_context, pending) => { reconciled++; assert.equal(pending.length, 0); return { exitCode: 23 }; }]]);
    assert.throws(() => DurableExecution.restore(source, checkpoint, { commands, fs, recoveries, invocations: original.invocations, fileOpenings: original.fileOpenings, predicateChecks: original.predicateChecks, directoryChecks: original.directoryChecks, descriptorResolutions: original.descriptorResolutions, globStats: original.globStats, directoryOpenings: original.directoryOpenings }), /incompatible/i);
    assert.equal(reconciled, 0);
    for (const change of ['cwd', 'env', 'fds'] as const) {
      const forged = structuredClone(state);
      const entry = Object.values(forged.tasks).flatMap(task => task.frames).find(frame => frame.kind === 'simple' && frame.invocation)!;
      assert.equal(entry.kind, 'simple'); assert.ok(entry.invocation);
      Object.assign(entry.invocation.context, { [change]: change === 'cwd' ? 'relative' : { key: 42 } });
      assert.throws(() => DurableExecution.restore(source, JSON.stringify(forged), { commands, fs, recoveries }), /snapshot/i);
    }
    assert.equal(reconciled, 0);
    controller.abort(); await assert.rejects(original.step());
    const execution = DurableExecution.restore(source, checkpoint, { commands, fs, recoveries });
    await execution.run();
    assert.equal(execution.result.exitCode, 23); assert.equal(effects, 1); assert.equal(reconciled, 1);
  } finally { finish.resolve(); controller.abort(); await fs.destroy(); }
});

test('terminating a stage releases pending IO without starting a deferred continuation', async () => {
  for (const recover of [false, true]) {
    const fs = createMemoryFuseFileSystem(), controller = new AbortController();
    let resumed = 0;
    const source = 'produce | read -N 4 value';
    const commands = new CommandRegistry([{ name: 'produce', execute: async context => {
      await context.stdout.write(new TextEncoder().encode('abcd')); return { exitCode: 0 };
    } }]);
    let execution = new DurableExecution(source, { commands, fs, signal: controller.signal, limits: { maxPipelineBytes: 1 } });
    try {
      while ((await execution.step()).kind !== 'after-command-write') { /* Retain one partially committed write. */ }
      const checkpoint = execution.snapshot(), state = JSON.parse(checkpoint) as Snapshot;
      const [taskId, task] = Object.entries(state.tasks).find(([, task]) => task.frames.some(frame => frame.kind === 'simple' && frame.invocation))!;
      const frame = task.frames.find(frame => frame.kind === 'simple' && frame.invocation)!;
      assert.equal(frame.kind, 'simple'); assert.ok(frame.invocation);
      const recoveries = recover ? new Map<string, InvocationContinuation>([[frame.invocation.id, async (_context, pending) => {
        resumed++; await Promise.all(pending.map(operation => operation.result)); return { exitCode: 0 };
      }]]) : undefined;
      if (recover) {
        controller.abort(); await assert.rejects(execution.step());
        execution = DurableExecution.restore(source, checkpoint, { commands, fs, ...(recoveries ? { recoveries } : {}) });
      }
      execution.deliverSignal('TERM', taskId);
      for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
        await execution.step();
        execution = DurableExecution.restore(source, execution.snapshot(), { commands, fs, invocations: execution.invocations, ...(recoveries ? { recoveries } : {}), fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
      }
      assert.equal(execution.executionState, 'finished'); assert.equal(execution.result.exitCode, 1);
      assert.equal(execution.invocations.size, 0); assert.equal(resumed, 0);
      const finished = JSON.parse(execution.snapshot()) as Snapshot;
      assert.equal(finished.pendingBytes, 0); assert.equal(finished.pendingOperations, 0);
    } finally { controller.abort(); await fs.destroy(); }
  }
});
