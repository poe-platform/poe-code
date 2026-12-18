import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand, type GitCommandsOptions } from './index.js';

const encoder = new TextEncoder();
const expired = { reason: 'execution expired' };
const done = { exitCode: 0, stdout: 'ok', stderr: '', entries: null };
function engine(t: TestContext, output: () => unknown = () => done) {
  const state = { executions: 0, allocations: 0, frees: 0, clears: 0 };
  t.mock.method(WebAssembly, 'Instance', function () {
    const buffer = new ArrayBuffer(65536);
    let length = 0;
    return { exports: {
      memory: { buffer },
      git_alloc() { state.allocations++; return 0; },
      git_execute() {
        state.executions++;
        const bytes = encoder.encode(JSON.stringify(output()));
        new Uint8Array(buffer, 32768, bytes.length).set(bytes);
        length = bytes.length;
        return 32768;
      },
      git_output_len: () => length,
      git_free() { state.frees++; },
      git_clear_output() { state.clears++; },
    } };
  });
  return state;
}
function context(fs: CommandContext['fs'], checkBudget: () => void): CommandContext {
  return { command: 'git', args: ['status'], cwd: '/repo', env: {}, fs, checkBudget,
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write() {} }, stderr: { async write() {} } } as CommandContext;
}
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/.git', { recursive: true });
  await writeFuseFile(fs, '/repo/.git/HEAD', encoder.encode('ref: refs/heads/main\n'));
  await writeFuseFile(fs, '/repo/first', encoder.encode('first'));
  await writeFuseFile(fs, '/repo/second', encoder.encode('second'));
  return fs;
}

test('expired entry budget prevents filesystem, WASM, HTTP and output work', async t => {
  const state = engine(t);
  const fs = await fixture();
  const lookup = t.mock.method(fs, 'lookup');
  const http = t.mock.fn(async () => ({ status: 200, headers: {}, body: new Uint8Array() }));
  let checks = 0;
  const ctx = context(fs, () => { if (++checks === 1) throw expired; });
  const stdout = t.mock.method(ctx.stdout, 'write');
  const stderr = t.mock.method(ctx.stderr, 'write');
  await assert.rejects(createGitCommand({ wasmModule: {}, http }).execute(ctx), error => error === expired);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(state.allocations, 0);
  assert.equal(http.mock.callCount(), 0);
  assert.equal(stdout.mock.callCount(), 0);
  assert.equal(stderr.mock.callCount(), 0);
});

test('expiry during snapshot stops subsequent file reads before the engine', async t => {
  const state = engine(t);
  const fs = await fixture();
  const read = t.mock.method(fs, 'read');
  const ctx = context(fs, () => { if (read.mock.callCount() > 0) throw expired; });
  await assert.rejects(createGitCommand({ wasmModule: {}, limits: { maxEntries: 20 } }).execute(ctx), error => error === expired);
  assert.equal(read.mock.callCount(), 1);
  assert.equal(state.executions, 0);
});

test('expiry after HTTP prevents another replay and preserves engine cleanup', async t => {
  let responses = 0;
  const state = engine(t, () => responses < 2 ? { ...done, request: { url: 'https://example.test/repo', method: 'GET', headers: {}, body: '0102' } } : done);
  const fs = await fixture();
  const options: GitCommandsOptions = { wasmModule: {}, http: async () => {
    responses++;
    return { status: 200, headers: {}, body: encoder.encode('response') };
  } };
  await assert.rejects(createGitCommand(options).execute(context(fs, () => { if (responses === 1) throw expired; })), error => error === expired);
  assert.equal(responses, 1);
  assert.equal(state.executions, 1);
  assert.equal(state.frees, state.allocations);
  assert.equal(state.clears, state.executions);
});

test('expiry after engine return frees its buffers before stopping publication', async t => {
  const state = engine(t, () => ({ ...done, entries: [{ path: '/created', kind: 'file', mode: 0o644, data: '61' }] }));
  const fs = createMemoryFuseFileSystem();
  const write = t.mock.method(fs, 'write');
  await assert.rejects(createGitCommand({ wasmModule: {} }).execute(context(fs, () => { if (state.executions) throw expired; })), error => error === expired);
  assert.equal(write.mock.callCount(), 0);
  assert.equal(state.frees, state.allocations);
  assert.equal(state.clears, state.executions);
});

test('expiry during publication stops before the next file', async t => {
  const state = engine(t, () => ({ ...done, entries: ['first', 'second'].map(name => ({ path: `/${name}`, kind: 'file', mode: 0o644, data: '61' })) }));
  const fs = createMemoryFuseFileSystem();
  const write = t.mock.method(fs, 'write');
  await assert.rejects(createGitCommand({ wasmModule: {} }).execute(context(fs, () => { if (write.mock.callCount()) throw expired; })), error => error === expired);
  assert.equal(write.mock.callCount(), 1);
  assert.equal(state.frees, state.allocations);
  assert.equal(state.clears, state.executions);
});

test('one-shot budget failures retain identity and release reservations at every checkpoint', async t => {
  let replies = 0;
  const state = engine(t, () => replies < 2
    ? { ...done, request: { url: 'https://example.test/repo', method: 'GET', headers: {}, body: '0102' } }
    : { ...done, entries: [{ path: '/new', kind: 'file', mode: 0o644, data: '61' }] });
  let totalChecks = 0;
  for (let deny = 0; deny <= totalChecks; deny++) {
    replies = 0;
    let checks = 0, live = 0;
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, '/old', encoder.encode('old'));
    const ctx = context(fs, () => { if (++checks === deny) throw expired; });
    const command = createGitCommand({ wasmModule: {}, http: async () => {
      replies++;
      return { status: 200, headers: {}, body: encoder.encode('reply') };
    } });
    const work = command.execute({ ...ctx, memoryBudget: { reserve(bytes) {
      live += bytes;
      return () => { live -= bytes; };
    } } });
    if (deny === 0) {
      assert.equal((await work).exitCode, 0);
      totalChecks = checks;
      assert.ok(totalChecks > 0);
    } else await assert.rejects(work, error => error === expired, `checkpoint ${deny}`);
    assert.equal(live, 0, `checkpoint ${deny} releases memory`);
    assert.equal(state.frees, state.allocations, `checkpoint ${deny} frees engine input`);
    assert.equal(state.clears, state.executions, `checkpoint ${deny} clears engine output`);
  }
});

test('clean-diff hashing propagates expiry without falling back to the engine', async t => {
  const { createHash } = await import('node:crypto');
  const state = engine(t);
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/.git', { recursive: true });
  const index = Buffer.alloc(12 + 2 * 72 + 20);
  index.write('DIRC'); index.writeUInt32BE(2, 4); index.writeUInt32BE(2, 8);
  for (let i = 0; i < 2; i++) {
    const path = `file${i}`, offset = 12 + i * 72;
    index.writeUInt32BE(0o100644, offset + 24);
    index.writeUInt16BE(path.length, offset + 60);
    index.write(path, offset + 62);
    createHash('sha1').update('blob 7\0payload').digest().copy(index, offset + 40);
    await writeFuseFile(fs, `/repo/${path}`, encoder.encode('payload'));
  }
  createHash('sha1').update(index.subarray(0, -20)).digest().copy(index, index.length - 20);
  await writeFuseFile(fs, '/repo/.git/index', index);
  let hashes = 0, live = 0, failed = false;
  const original = crypto.subtle.digest.bind(crypto.subtle);
  t.mock.method(crypto.subtle, 'digest', async (...args: Parameters<typeof original>) => {
    hashes++;
    return original(...args);
  });
  const ctx = context(fs, () => {
    if (hashes >= 2 && !failed) { failed = true; throw expired; }
  });
  await assert.rejects(createGitCommand().execute({ ...ctx, args: ['diff'], memoryBudget: { reserve(bytes) {
    live += bytes;
    return () => { live -= bytes; };
  } } }), error => error === expired);
  assert.equal(state.executions, 0);
  assert.equal(live, 0);
});

test('expiry while consuming stdin closes the source without another engine replay', async t => {
  const state = engine(t, () => ({ ...done, needsStdin: true }));
  let chunks = 0, closed = false;
  const ctx = context(createMemoryFuseFileSystem(), () => { if (chunks) throw expired; });
  await assert.rejects(createGitCommand({ wasmModule: {} }).execute({ ...ctx, stdin: (async function* () {
    try {
      chunks++; yield encoder.encode('first');
      chunks++; yield encoder.encode('second');
    } finally { closed = true; }
  })() }), error => error === expired);
  assert.equal(chunks, 1);
  assert.equal(closed, true);
  assert.equal(state.executions, 1);
  assert.equal(state.frees, state.allocations);
  assert.equal(state.clears, state.executions);
});

test('alias expansion consults the owning budget and releases reservations on expiry', async t => {
  let aliasChecks = 0;
  let insideAlias = false;
  let live = 0;
  let frees = 0;
  const fs = await fixture();
  t.mock.method(WebAssembly, 'Instance', function (_module: object, imports: WebAssembly.Imports) {
    const buffer = new ArrayBuffer(65536);
    let length = 0;
    return { exports: {
      memory: { buffer },
      git_alloc() { return 0; },
      git_execute() {
        insideAlias = true;
        try {
          const check = imports.git_host!.check_budget as () => number;
          assert.equal(check(), 1);
          assert.equal(check(), 0);
        } finally { insideAlias = false; }
        const bytes = encoder.encode(JSON.stringify(done));
        new Uint8Array(buffer, 32768, bytes.length).set(bytes);
        length = bytes.length;
        return 32768;
      },
      git_output_len: () => length,
      git_free() { frees++; },
      git_clear_output() {},
    } };
  });
  const ctx = context(fs, () => { if (insideAlias && ++aliasChecks === 2) throw expired; });
  await assert.rejects(createGitCommand({ wasmModule: {} }).execute({ ...ctx, memoryBudget: {
    reserve(bytes) { live += bytes; return () => { live -= bytes; }; },
  } }), error => error === expired);
  assert.equal(aliasChecks, 2);
  assert.equal(frees, 1);
  assert.equal(live, 0);
});
