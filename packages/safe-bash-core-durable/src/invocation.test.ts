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
