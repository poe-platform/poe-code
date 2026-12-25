import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { FsError } from 'safe-bash-contracts';
import { Invocation } from './invocation.js';

test('host commands suspend on queued IO and completion waits for accepted writes', async () => {
  const fs = createMemoryFuseFileSystem();
  let retained = 0, calls = 0;
  const controller = new AbortController();
  let changed = Promise.withResolvers<void>();
  const command = new Invocation({ command: 'copy', args: [], cwd: '/', env: {}, fs, signal: controller.signal }, async context => {
    calls++;
    for await (const bytes of context.stdin) {
      void context.stdout.write(bytes);
      break;
    }
    return { exitCode: 7 };
  }, () => changed.resolve(), bytes => { retained += bytes; return () => { retained -= bytes; }; });
  try {
    assert.equal(calls, 1); assert.equal(command.result, undefined);
    const read = command.requests[0]!; assert.equal(read.kind, 'read');
    command.settle(read.id, { ok: true, value: Uint8Array.of(0, 255) });
    changed = Promise.withResolvers<void>();
    await changed.promise;
    assert.equal(retained, 2); assert.equal(command.result, undefined);
    const write = command.requests[0]!; assert.equal(write.kind, 'write'); assert.deepEqual(write.bytes, [0, 255]);
    assert.throws(() => command.settle(write.id, { ok: true, value: null }), /incomplete/i);
    write.offset = 2;
    command.settle(write.id, { ok: true, value: null });
    // The command's async iterator cleanup may settle after the write notification.
    await command.finished;
    assert.deepEqual(command.result, { exitCode: 7 }); assert.equal(retained, 0); assert.equal(calls, 1);
  } finally { controller.abort(); await fs.destroy(); }
});

test('pending command receipts reject stale effects and retain immutable write bytes', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const bytes = Uint8Array.of(1, 2, 3);
  const command = new Invocation({ command: 'emit', args: [], cwd: '/', env: {}, fs, signal: controller.signal }, async context => {
    await context.stdout.write(bytes); return { exitCode: 0 };
  }, () => {}, () => () => {});
  try {
    const saved = command.checkpoint(); bytes.fill(9);
    assert.equal(command.matches(saved), true);
    const request = command.requests[0]!; assert.equal(request.kind, 'write'); assert.deepEqual(request.bytes, [1, 2, 3]);
    request.offset = 1; assert.equal(command.matches(saved), false);
    const partial = command.checkpoint(); assert.equal(command.matches(partial), true);
    partial.requests[0]!.id++; assert.equal(command.matches(partial), false);
    request.offset = 3; command.settle(request.id, { ok: true, value: null }); await command.finished;
    assert.equal(command.matches(saved), false); assert.deepEqual(command.result, { exitCode: 0 });
  } finally { controller.abort(); await fs.destroy(); }
});

test('broken pipe reaches the host command and can produce the ordinary SIGPIPE exit status', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let retained = 0;
  const command = new Invocation({ command: 'yes', args: [], cwd: '/', env: {}, fs, signal: controller.signal }, async context => {
    try { await context.stdout.write(Uint8Array.of(121, 10)); }
    catch (reason) { if (reason instanceof FsError && reason.code === 'EPIPE') return { exitCode: 141 }; throw reason; }
    return { exitCode: 0 };
  }, () => {}, bytes => { retained += bytes; return () => { retained -= bytes; }; });
  try {
    command.settle(command.requests[0]!.id, { ok: false, reason: new FsError('EPIPE') }); await command.finished;
    assert.deepEqual(command.result, { exitCode: 141 }); assert.equal(command.failure, undefined); assert.equal(retained, 0);
  } finally { controller.abort(); await fs.destroy(); }
});

test('cancelling an active descriptor write retires its remaining bytes without failing the invocation', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), operation = new AbortController();
  const start = Promise.withResolvers<void>(), queued = Promise.withResolvers<void>(), reason = new Error('cancel write');
  let retained = 0;
  const invocation = new Invocation({ command: 'writer', args: [], cwd: '/', env: {}, fs, signal: controller.signal }, async () => {
    await start.promise;
    await assert.rejects(invocation.writeDescriptor(4, Uint8Array.of(1, 2, 3), operation.signal), error => error === reason);
    return { exitCode: 0 };
  }, () => queued.resolve(), bytes => { retained += bytes; return () => { retained -= bytes; }; });
  try {
    start.resolve(); await queued.promise;
    const request = invocation.requests[0]!; assert.equal(request.kind, 'write');
    request.offset = 1; request.charged = true; invocation.begin(request.id);
    operation.abort(reason); assert.equal(invocation.requests.length, 1);
    invocation.defer(request.id); await invocation.finished;
    assert.equal(retained, 0); assert.equal(invocation.failure, undefined);
    assert.deepEqual(invocation.result, { exitCode: 0 });
    assert.deepEqual(invocation.checkpoint(), { issued: 1, completed: 1, requests: [], handles: [] });
  } finally { controller.abort(); await fs.destroy(); }
});

test('cancellation rejects all queued IO and cannot be swallowed by the host handler', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let retained = 0, late: Promise<void> | undefined;
  const command = new Invocation({ command: 'emit', args: [], cwd: '/', env: {}, fs, signal: controller.signal }, async context => {
    try { await Promise.all([context.stdout.write(Uint8Array.of(1)), context.stderr.write(Uint8Array.of(2))]); } catch { /* Host code cannot erase cancellation. */ }
    late = context.stdout.write(Uint8Array.of(3));
    return { exitCode: 0 };
  }, () => {}, bytes => { retained += bytes; return () => { retained -= bytes; }; });
  try {
    const reason = new Error('cancelled'); controller.abort(reason); await command.finished;
    await assert.rejects(late!, error => error === reason);
    assert.equal(command.failure?.reason, reason); assert.equal(command.result, undefined);
    assert.equal(command.requests.length, 0); assert.equal(retained, 0);
    assert.throws(() => command.checkpoint(), /failed/i);
  } finally { await fs.destroy(); }
});

test('queued byte admission fails before copying or performing any output', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  const reason = new Error('pending byte limit');
  const command = new Invocation({ command: 'emit', args: [], cwd: '/', env: {}, fs, signal: controller.signal }, async context => {
    try { await context.stdout.write(Uint8Array.of(1, 2)); } catch { /* Admission remains fatal. */ }
    return { exitCode: 0 };
  }, () => {}, () => { throw reason; });
  try {
    await command.finished;
    assert.equal(command.failure?.reason, reason); assert.equal(command.requests.length, 0);
  } finally { controller.abort(); await fs.destroy(); }
});

test('explicit continuation resumes saved IO offsets and receives pending read results', async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  let retained = 0;
  const checkpoint = { issued: 7, completed: 5, handles: [], requests: [
    { id: 5, kind: 'write' as const, fd: 1 as const, bytes: [10, 20, 30], offset: 2, charged: true },
    { id: 6, kind: 'read' as const },
  ] };
  const command = new Invocation({ command: 'copy', args: [], cwd: '/', env: {}, fs, signal: controller.signal }, async (context, pending) => {
    await pending[0]!.result;
    const input = await pending[1]!.result;
    assert.deepEqual(input, Uint8Array.of(40));
    await context.stderr.write(Uint8Array.of(50));
    return { exitCode: 9 };
  }, () => {}, bytes => { retained += bytes; return () => { retained -= bytes; }; }, checkpoint);
  try {
    assert.deepEqual(command.checkpoint(), checkpoint);
    assert.equal(retained, 3);
    checkpoint.requests[0]!.offset = 0;
    const write = command.requests[0]!;
    assert.equal(write.kind, 'write'); assert.equal(write.offset, 2);
    write.offset = 3;
    command.settle(5, { ok: true, value: null });
    command.settle(6, { ok: true, value: Uint8Array.of(40) });
    for (let index = 0; index < 10 && command.requests.length === 0; index++) await Promise.resolve();
    const next = command.requests[0]!;
    assert.equal(next.id, 7); assert.equal(next.kind, 'write'); assert.deepEqual(next.bytes, [50]);
    assert.equal(retained, 1);
    next.offset = 1;
    command.settle(next.id, { ok: true, value: null }); await command.finished;
    assert.deepEqual(command.result, { exitCode: 9 }); assert.equal(retained, 0);
    assert.deepEqual(command.checkpoint(), { issued: 8, completed: 8, requests: [], handles: [] });
  } finally { controller.abort(); await fs.destroy(); }
});
