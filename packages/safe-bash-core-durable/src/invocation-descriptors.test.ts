import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createDeviceFuseFileSystem, createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { openFuseFile, writeFuseFile, readFuseFile, renameFusePath } from 'safe-bash-contracts';
import { CommandRegistry, DurableExecution, type InvocationContinuation } from './index.js';
import type { Snapshot } from './machine.js';

test('command filesystem descriptor reads and writes checkpoint through streaming pipes', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { calls++; await context.stdout.write(Uint8Array.of(0, 255, 10, 11)); return { exitCode: 0 }; } },
    { name: 'copyfd', execute: async context => {
      calls++;
      const input = await openFuseFile(context.fs, '/dev/stdin', { flag: 'r' });
      const output = await openFuseFile(context.fs, '/dev/fd/3', { flag: 'w' });
      try {
        while (true) {
          const bytes = await context.fs.read(input.ino, input.fh, 0n, 1);
          if (!bytes.length) break;
          assert.equal(bytes.length, 1);
          await context.fs.write!(output.ino, output.fh, 0n, bytes);
        }
      } finally { await input.release(); await output.release(); }
      return { exitCode: 0 };
    } },
    { name: 'copy', execute: async context => { calls++; for await (const bytes of context.stdin!) await context.stdout.write(bytes); return { exitCode: 0 }; } },
  ]);
  const source = 'emit | copyfd 3>&1 | copy';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
    for (let count = 0; count < 300 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(calls, 3);
    assert.deepEqual([...execution.result.stdout], [0, 255, 10, 11]); assert.equal(execution.result.exitCode, 0);
    const state = JSON.parse(execution.snapshot()); assert.deepEqual(state.pipes, {}); assert.deepEqual(state.tasks, {});
  } finally { await fs.destroy(); }
});

for (const flag of ['w', 'a'] as const) test('command descriptor output preserves regular-file acquisition semantics: ' + flag, async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/out', new TextEncoder().encode('before'));
  const commands = new CommandRegistry([{ name: 'writefd', execute: async context => {
    const file = await openFuseFile(context.fs, '/dev/fd/3', { flag });
    try {
      const bytes = new TextEncoder().encode('after');
      if (flag === 'a') await context.fs.append!(file.ino, file.fh, bytes);
      else await context.fs.write!(file.ino, file.fh, 0n, bytes);
    } finally { await file.release(); }
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('writefd 3<>/out', { fs, commands }); await execution.run();
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/out')), flag === 'a' ? 'beforeafter' : 'after');
    await writeFuseFile(fs, '/alive', Uint8Array.of(1)); assert.deepEqual([...await readFuseFile(fs, '/alive')], [1]);
  } finally { await fs.destroy(); }
});

test('descriptor read cancellation while paused retires the request without consuming input', async () => {
  const fs = createMemoryFuseFileSystem(), request = new AbortController(), reached = Promise.withResolvers<void>(), cancelled = Promise.withResolvers<void>();
  const reason = new Error('cancel just this read');
  const commands = new CommandRegistry([{ name: 'readfd', execute: async context => {
    const file = await openFuseFile(context.fs, '/dev/stdin', { flag: 'r' });
    try { await assert.rejects(context.fs.read(file.ino, file.fh, 0n, 1, { signal: request.signal }), error => error === reason); }
    finally { await file.release(); cancelled.resolve(); }
    for await (const bytes of context.stdin!) await context.stdout.write(bytes);
    return { exitCode: 0 };
  } }]);
  const original = new DurableExecution('readfd', { fs, commands, stdin: 'abc' });
  const running = original.run({ onBoundary: event => { if (event.kind === 'before-command-read') { reached.resolve(); return 'pause'; } } });
  try {
    await reached.promise; await original.pause(); request.abort(reason); await cancelled.promise;
    const checkpoint = original.snapshot();
    assert.equal((JSON.parse(checkpoint) as Snapshot).inputBytes, 0);
    const restored = DurableExecution.restore('readfd', checkpoint, { fs, commands, invocations: original.invocations, fileOpenings: original.fileOpenings, predicateChecks: original.predicateChecks, directoryChecks: original.directoryChecks, descriptorResolutions: original.descriptorResolutions, globStats: original.globStats, directoryOpenings: original.directoryOpenings });
    original.resume(); await assert.rejects(running, /transferred/i);
    await restored.run(); assert.equal(new TextDecoder().decode(restored.result.stdout), 'abc');
    assert.equal((JSON.parse(restored.snapshot()) as Snapshot).pendingOperations, 0);
  } finally { request.abort(reason); await fs.destroy(); }
});

test('a pending descriptor read recovers explicitly without invoking either command again', async () => {
  const fs = createMemoryFuseFileSystem(); let effects = 0;
  const commands = new CommandRegistry([
    { name: 'emit', execute: async context => { effects++; await context.stdout.write(Uint8Array.of(65)); return { exitCode: 0 }; } },
    { name: 'readfd', execute: async context => {
      effects++; const file = await openFuseFile(context.fs, '/dev/fd/3', { flag: 'r' });
      try { await context.stdout.write(await context.fs.read(file.ino, file.fh, 0n, 1)); }
      finally { await file.release(); }
      return { exitCode: 7 };
    } },
  ]);
  const source = 'emit | readfd 3<&0';
  const original = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1 } });
  try {
    let checkpoint = '';
    for (let count = 0; count < 100; count++) {
      const event = await original.step();
      if (event.kind === 'before-command-read') { checkpoint = original.snapshot(); break; }
    }
    assert.ok(checkpoint); assert.equal(effects, 2);
    const state = JSON.parse(checkpoint) as Snapshot, recoveries = new Map<string, InvocationContinuation>();
    for (const task of [state, ...Object.values(state.tasks)]) for (const frame of task.frames) {
      if (frame.kind !== 'simple' || !frame.invocation?.started) continue;
      const reader = frame.args[0] === 'readfd';
      if (reader) {
        assert.deepEqual(frame.invocation.checkpoint.requests, [{ id: 1, kind: 'read', handle: 0, size: 1 }]);
        assert.deepEqual(frame.invocation.checkpoint.handles, [{ id: 0, fd: 3, mode: 'r' }]);
      }
      recoveries.set(frame.invocation.id, async (context, pending) => {
        for (const request of pending) {
          const bytes = await request.result;
          if (reader) { assert.ok(bytes instanceof Uint8Array); await context.stdout.write(bytes); }
        }
        return { exitCode: reader ? 7 : 0 };
      });
    }
    let execution = DurableExecution.restore(source, checkpoint, { fs, commands, recoveries });
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(effects, 2);
    assert.equal(execution.result.exitCode, 7); assert.deepEqual([...execution.result.stdout], [65]);
  } finally { await fs.destroy(); }
});

test('descriptor output keeps streaming and observes an early reader close as SIGPIPE', async () => {
  const fs = createMemoryFuseFileSystem(); let producers = 0, consumers = 0;
  const commands = new CommandRegistry([
    { name: 'yesfd', execute: async context => {
      producers++; const file = await openFuseFile(context.fs, '/dev/stdout', { flag: 'w' });
      try { while (true) await context.fs.write!(file.ino, file.fh, 0n, Uint8Array.of(120)); }
      finally { await file.release(); }
    } },
    { name: 'onefd', execute: async context => {
      consumers++; const file = await openFuseFile(context.fs, '/dev/stdin', { flag: 'r' });
      try { await context.stdout.write(await context.fs.read(file.ino, file.fh, 0n, 1)); }
      finally { await file.release(); }
      return { exitCode: 0 };
    } },
  ]);
  const source = 'set -o pipefail; yesfd | onefd';
  try {
    let execution = new DurableExecution(source, { fs, commands, limits: { maxPipelineBytes: 1, maxOutputBytes: 50 } });
    for (let count = 0; count < 200 && execution.executionState !== 'finished'; count++) {
      await execution.step(); execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(producers, 1); assert.equal(consumers, 1);
    assert.equal(execution.result.exitCode, 141); assert.deepEqual([...execution.result.stdout], [120]);
    assert.deepEqual((JSON.parse(execution.snapshot()) as Snapshot).pipes, {});
  } finally { await fs.destroy(); }
});

test('descriptor reads retain sizes, allow zero bytes, and reject forged request metadata', async () => {
  const fs = createMemoryFuseFileSystem(); let calls = 0;
  const commands = new CommandRegistry([{ name: 'readfd', execute: async context => {
    calls++; const file = await openFuseFile(context.fs, '/dev/stdin', { flag: 'r' });
    try {
      assert.deepEqual([...await context.fs.read(file.ino, file.fh, 0n, 0)], []);
      await context.stdout.write(await context.fs.read(file.ino, file.fh, 0n, 2));
    } finally { await file.release(); }
    return { exitCode: 0 };
  } }]);
  try {
    let execution = new DurableExecution('readfd', { fs, commands, stdin: 'abc' }); let checked = false;
    for (let count = 0; count < 100 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step(), checkpoint = execution.snapshot();
      if (event.kind === 'before-command-read' && !checked) {
        checked = true;
        for (const corrupt of [
          (request: Record<string, unknown>) => { request.fd = -1; },
          (request: Record<string, unknown>) => { request.fd = '0'; },
          (request: Record<string, unknown>) => { request.size = -1; },
          (request: Record<string, unknown>) => { request.size = 0.5; },
          (request: Record<string, unknown>) => { delete request.size; },
        ]) {
          const state = JSON.parse(checkpoint) as Snapshot;
          const frame = state.frames.find(frame => frame.kind === 'simple' && frame.invocation)!;
          assert.equal(frame.kind, 'simple'); corrupt(frame.invocation!.checkpoint.requests[0]!);
          assert.throws(() => DurableExecution.restore('readfd', JSON.stringify(state), { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings }), /Invalid durable shell snapshot/);
        }
      }
      execution = DurableExecution.restore('readfd', checkpoint, { fs, commands, invocations: execution.invocations, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings });
    }
    assert.ok(checked); assert.equal(execution.executionState, 'finished'); assert.equal(calls, 1);
    assert.equal(new TextDecoder().decode(execution.result.stdout), 'ab');
    assert.equal((JSON.parse(execution.snapshot()) as Snapshot).inputBytes, 2);
  } finally { await fs.destroy(); }
});

test('command cancellation closes descriptor handles and leaves the borrowed filesystem usable', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), opened = Promise.withResolvers<void>(), retired = Promise.withResolvers<void>();
  let released = 0;
  const commands = new CommandRegistry([
    { name: 'hold', execute: context => new Promise((_resolve, reject) => { context.signal.addEventListener('abort', () => reject(context.signal.reason), { once: true }); }) },
    { name: 'readfd', execute: async context => {
      const file = await openFuseFile(context.fs, '/dev/stdin', { flag: 'r' }); opened.resolve();
      try { await context.fs.read(file.ino, file.fh, 0n, 1); }
      finally { try { await file.release(); } finally { released++; retired.resolve(); } }
      return { exitCode: 0 };
    } },
  ]);
  const execution = new DurableExecution('hold | readfd', { fs, commands, signal: controller.signal });
  const running = execution.run(), reason = new Error('cancel pipeline');
  const stopped = assert.rejects(running, error => error === reason);
  try {
    await opened.promise; controller.abort(reason); await stopped; await retired.promise;
    assert.equal(released, 1); assert.equal(execution.invocations.size, 0);
    await writeFuseFile(fs, '/still-open', Uint8Array.of(7)); assert.deepEqual([...await readFuseFile(fs, '/still-open')], [7]);
  } finally { controller.abort(reason); await stopped; await fs.destroy(); }
});

test('command descriptor opens use retained regular inodes with independent file offsets', async () => {
  const fs = createMemoryFuseFileSystem(); await writeFuseFile(fs, '/input', new TextEncoder().encode('abc'));
  const commands = new CommandRegistry([{ name: 'reopen', execute: async context => {
    const input = await openFuseFile(context.fs, '/dev/fd/3', { flag: 'r' });
    try {
      assert.equal(await context.fs.seekEnd!(input.ino, input.fh), 3n);
      await context.stdout.write(await context.fs.read(input.ino, input.fh, 0n, 1));
    }
    finally { await input.release(); }
    return { exitCode: 0 };
  } }]);
  const source = '{ read -n1 -u3 first; reopen; read -n1 -u3 second; } 3</input';
  try {
    let execution = new DurableExecution(source, { fs, commands }); let replaced = false;
    for (let count = 0; count < 150 && execution.executionState !== 'finished'; count++) {
      const event = await execution.step();
      if (event.kind === 'before-invocation' && !replaced) {
        replaced = true; await renameFusePath(fs, '/input', '/moved');
        await writeFuseFile(fs, '/input', new TextEncoder().encode('replacement'));
      }
      execution = DurableExecution.restore(source, execution.snapshot(), { fs, commands, files: execution.files, fileOpenings: execution.fileOpenings, predicateChecks: execution.predicateChecks, directoryChecks: execution.directoryChecks, descriptorResolutions: execution.descriptorResolutions, globStats: execution.globStats, directoryOpenings: execution.directoryOpenings, invocations: execution.invocations });
    }
    assert.equal(execution.executionState, 'finished'); assert.equal(new TextDecoder().decode(execution.result.stdout), 'a');
    const state = JSON.parse(execution.snapshot()); assert.equal(state.variables.first, 'a'); assert.equal(state.variables.second, 'b');
    assert.ok(replaced); assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/moved')), 'abc');
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, '/input')), 'replacement');
  } finally { await fs.destroy(); }
});

for (const path of ['/dev/fd/99', '/dev/fd/3']) test('command filesystem rejects unavailable descriptors: ' + path, async () => {
  const fs = createMemoryFuseFileSystem(); let checked = false;
  const commands = new CommandRegistry([{ name: 'missing', execute: async context => {
    await assert.rejects(openFuseFile(context.fs, path, { flag: 'r' }), { code: 'ENOENT' }); checked = true;
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('missing 3<&-', { fs, commands }); await execution.run();
    assert.ok(checked); assert.equal(execution.result.exitCode, 0);
  } finally { await fs.destroy(); }
});

test('command filesystem rejects incompatible stream access before admitting IO', async () => {
  const fs = createMemoryFuseFileSystem(); let checked = false;
  const commands = new CommandRegistry([{ name: 'access', execute: async context => {
    await assert.rejects(openFuseFile(context.fs, '/dev/stdin', { flag: 'w' }), { code: 'EACCES' });
    await assert.rejects(openFuseFile(context.fs, '/dev/stdout', { flag: 'r' }), { code: 'EACCES' }); checked = true;
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('access', { fs, commands, stdin: 'saved' }); await execution.run();
    assert.ok(checked); const state = JSON.parse(execution.snapshot()) as Snapshot;
    assert.equal(state.inputBytes, 0); assert.equal(state.outputBytes, 0); assert.equal(state.pendingOperations, 0);
  } finally { await fs.destroy(); }
});

test('descriptor writes obey the shared output budget even when commands catch failures', async () => {
  const fs = createMemoryFuseFileSystem();
  const commands = new CommandRegistry([{ name: 'overflow', execute: async context => {
    const file = await openFuseFile(context.fs, '/dev/fd/3', { flag: 'w' });
    try { await context.fs.write!(file.ino, file.fh, 0n, Uint8Array.of(1, 2, 3)); }
    catch { /* A command cannot discard the execution budget. */ }
    finally { await file.release(); }
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('overflow 3>&1', { fs, commands, limits: { maxOutputBytes: 2 } });
    await assert.rejects(execution.run(), /Output byte limit exceeded/);
    assert.deepEqual([...execution.result.stdout], []); assert.equal(execution.invocations.size, 0);
  } finally { await fs.destroy(); }
});


test('command descriptor overlays preserve explicitly supplied filesystem descriptors', async () => {
  const backing = createMemoryFuseFileSystem(); let reads = 0, releases = 0;
  const attr = { type: 'fifo' as const, mode: 0o010400, size: 0n };
  const supplied = { identity: {}, getattr: async () => attr, access: async () => {}, open: async () => ({
    getattr: async () => attr,
    read: async () => { reads++; return Uint8Array.of(65); },
    release: async () => { releases++; },
  }) };
  const fs = createDeviceFuseFileSystem(backing, { keys: () => [7], get: fd => fd === 7 ? supplied : undefined });
  const commands = new CommandRegistry([{ name: 'custom', execute: async context => {
    const file = await openFuseFile(context.fs, '/dev/fd/7', { flag: 'r' });
    try { await context.stdout.write(await context.fs.read(file.ino, file.fh, 0n, 1)); }
    finally { await file.release(); }
    return { exitCode: 0 };
  } }]);
  try {
    const execution = new DurableExecution('custom', { fs, commands }); await execution.run();
    assert.equal(execution.result.exitCode, 0); assert.deepEqual([...execution.result.stdout], [65]); assert.equal(reads, 1); assert.equal(releases, 1);
    await writeFuseFile(fs, '/alive', Uint8Array.of(1));
  } finally { await fs.destroy(); }
});
