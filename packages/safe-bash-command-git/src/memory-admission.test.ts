import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile } from '@poe-code/safe-fs/core';
import type { CommandContext } from 'safe-bash-contracts';
import { createGitCommand, type GitCommandsOptions } from './index.js';

const encoder = new TextEncoder();
const refusal = new Error('memory refused');
function budget(deny = Infinity) {
  return { live: 0, peak: 0, calls: 0, reserve(bytes: number) {
    assert.ok(Number.isSafeInteger(bytes) && bytes >= 0);
    if (++this.calls === deny) throw refusal;
    this.live += bytes;
    this.peak = Math.max(this.peak, this.live);
    let released = false;
    return () => {
      assert.equal(released, false, 'reservation released exactly once');
      released = true;
      this.live -= bytes;
    };
  } };
}
function engine(t: TestContext, output: (request: any) => unknown) {
  const state = { allocations: 0, executions: 0, frees: 0, clears: 0 };
  t.mock.method(WebAssembly, 'Instance', function () {
    const buffer = new ArrayBuffer(32768);
    let length = 0;
    return { exports: {
      memory: { buffer },
      git_alloc() { state.allocations++; return 0; },
      git_execute(_ptr: number, size: number) {
        state.executions++;
        const request = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer, 0, size)));
        const bytes = encoder.encode(JSON.stringify(output(request)));
        new Uint8Array(buffer, 16384, bytes.length).set(bytes);
        length = bytes.length;
        return 16384;
      },
      git_output_len: () => length,
      git_free() { state.frees++; },
      git_clear_output() { state.clears++; },
    } };
  });
  return state;
}
const done = { exitCode: 0, stdout: 'ok', stderr: '', entries: null };
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/.git', { recursive: true });
  await writeFuseFile(fs, '/repo/.git/HEAD', encoder.encode('ref: refs/heads/main\n'));
  await writeFuseFile(fs, '/repo/file', encoder.encode('payload'));
  return fs;
}
async function run(fs: CommandContext['fs'], memoryBudget: ReturnType<typeof budget>, options: GitCommandsOptions = {}, args = ['status'], controller = new AbortController()) {
  const context = { command: 'git', args, cwd: '/repo', env: {}, fs, memoryBudget,
    signal: controller.signal, stdin: (async function* () { yield encoder.encode('input'); })(),
    stdout: { async write() {} }, stderr: { async write() {} } } as unknown as CommandContext;
  return createGitCommand({ wasmModule: {}, ...options }).execute(context);
}

test('memory refusal precedes snapshot encoding and WASM allocation', async t => {
  const state = engine(t, () => done);
  const fs = await fixture();
  const read = t.mock.method(fs, 'read');
  const memory = budget(1);
  await assert.rejects(run(fs, memory), error => error === refusal);
  assert.equal(read.mock.callCount(), 0);
  assert.equal(state.allocations, 0);
  assert.equal(memory.live, 0);
});

test('every bridge reservation unwinds on refusal, including optional configuration', async t => {
  engine(t, () => done);
  const fs = await fixture();
  await writeFuseFile(fs, '/.gitconfig', encoder.encode('[user]\nname = Test\n'));
  const accepted = budget();
  assert.equal((await run(fs, accepted)).exitCode, 0);
  assert.ok(accepted.calls > 0);
  assert.equal(accepted.live, 0);
  for (let deny = 1; deny <= accepted.calls; deny++) {
    const memory = budget(deny);
    await assert.rejects(run(fs, memory), error => error === refusal, `reservation ${deny}`);
    assert.equal(memory.live, 0, `reservation ${deny} cleanup`);
  }
});

test('request admission precedes JSON serialization and WASM allocation', async t => {
  const state = engine(t, () => done);
  const stringify = t.mock.method(JSON, 'stringify');
  const memory = budget(1);
  await assert.rejects(run(createMemoryFuseFileSystem(), memory, {}, ['--version']), error => error === refusal);
  assert.equal(stringify.mock.callCount(), 0);
  assert.equal(state.allocations, 0);
  assert.equal(memory.live, 0);
});

for (const scenario of ['success', 'HTTP failure', 'cancellation', 'stdin'] as const) {
  test(`retained replay memory is balanced on ${scenario}`, async t => {
    const memory = budget();
    const controller = new AbortController();
    const state = engine(t, request => {
      // Snapshot hex, JSON text, UTF-8 input and WASM input coexist here.
      const inputBytes = encoder.encode(JSON.stringify(request)).length;
      assert.ok(memory.live >= inputBytes * 4 + 4 * ('payload'.length + 20));
      if (scenario === 'stdin') return request.stdin === undefined ? { ...done, needsStdin: true } : done;
      return request.responses.length === 2 ? done : { ...done, request: { url: 'https://example.test/repo', method: 'GET', headers: {}, body: '0102' } };
    });
    const fs = await fixture();
    let calls = 0;
    const work = run(fs, memory, { http: async request => {
      assert.deepEqual([...request.body], [1, 2]);
      assert.ok(memory.live > 0);
      calls++;
      if (scenario === 'HTTP failure') throw new Error('HTTP failed');
      if (scenario === 'cancellation') controller.abort(refusal);
      return { status: 200, headers: { example: 'header' }, body: encoder.encode('response') };
    } }, ['status'], controller);
    if (scenario === 'cancellation') await assert.rejects(work, error => error === refusal);
    else assert.equal((await work).exitCode, scenario === 'HTTP failure' ? 128 : 0);
    assert.equal(memory.live, 0);
    assert.equal(state.frees, state.allocations);
    assert.equal(state.clears, state.executions);
    if (scenario === 'success') assert.equal(calls, 2);
  });
}

// Tiny recorded-format DIRC entries avoid a native Git subprocess or engine setup.
async function indexedFiles(count = 2) {
  const { createHash } = await import('node:crypto');
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, '/repo/.git', { recursive: true });
  const index = Buffer.alloc(12 + count * 72 + 20);
  index.write('DIRC'); index.writeUInt32BE(2, 4); index.writeUInt32BE(count, 8);
  for (let i = 0; i < count; i++) {
    const path = `file${i}`;
    const offset = 12 + i * 72;
    index.writeUInt32BE(0o100644, offset + 24);
    index.writeUInt16BE(path.length, offset + 60);
    index.write(path, offset + 62);
    createHash('sha1').update('blob 7\0payload').digest().copy(index, offset + 40);
    await writeFuseFile(fs, `/repo/${path}`, encoder.encode('payload'));
  }
  createHash('sha1').update(index.subarray(0, -20)).digest().copy(index, index.length - 20);
  await writeFuseFile(fs, '/repo/.git/index', index);
  return fs;
}

test('clean diff admits index, tracked entries and concurrent hash buffers before use', async t => {
  const { isCleanDiff } = await import('./clean-diff.js');
  const fs = await indexedFiles();
  const memory = budget();
  const hashAdmissions: number[] = [];
  const original = crypto.subtle.digest.bind(crypto.subtle);
  const digest = t.mock.method(crypto.subtle, 'digest', async (...args: Parameters<typeof original>) => {
    assert.ok(memory.live >= args[1].byteLength + 20);
    hashAdmissions.push(memory.calls);
    return original(...args);
  });
  const signal = new AbortController().signal;
  assert.equal(await isCleanDiff(fs, '/repo', ['diff'], signal, memory), true);
  assert.equal(memory.live, 0);
  assert.equal(digest.mock.callCount(), 3);
  digest.mock.restore();
  for (let deny = 1; deny <= memory.calls; deny++) {
    const refused = budget(deny);
    await assert.rejects(isCleanDiff(fs, '/repo', ['diff'], signal, refused), error => error === refusal);
    assert.equal(refused.live, 0, `clean diff reservation ${deny}`);
  }
  const refused = budget(hashAdmissions[0]);
  const blockedDigest = t.mock.method(crypto.subtle, 'digest');
  await assert.rejects(isCleanDiff(fs, '/repo', ['diff'], signal, refused), error => error === refusal);
  assert.equal(blockedDigest.mock.callCount(), 0, 'hash buffer refusal precedes hashing');
});

test('clean diff waits for other hash jobs to settle on cancellation', async t => {
  const { isCleanDiff } = await import('./clean-diff.js');
  const fs = await indexedFiles();
  const memory = budget();
  const controller = new AbortController();
  const original = crypto.subtle.digest.bind(crypto.subtle);
  let calls = 0, finish!: () => void, started!: () => void;
  const pending = new Promise<void>(resolve => { finish = resolve; });
  const hashing = new Promise<void>(resolve => { started = resolve; });
  t.mock.method(crypto.subtle, 'digest', async (...args: Parameters<typeof original>) => {
    if (++calls === 2) { started(); await pending; }
    else if (calls === 3) controller.abort(refusal);
    return original(...args);
  });
  let settled = false;
  const work = isCleanDiff(fs, '/repo', ['diff'], controller.signal, memory).finally(() => { settled = true; });
  const rejected = assert.rejects(work, error => error === refusal);
  await hashing;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(settled, false);
  assert.ok(memory.live > 0);
  finish();
  await rejected;
  assert.equal(memory.live, 0);
});

for (const scenario of ['HTTP replay', 'stdin replay', 'publication'] as const) {
  test(`refusal releases all retained representations during ${scenario}`, async t => {
    const state = engine(t, request => {
      if (scenario === 'publication') return { ...done, stdoutBytes: '0061', entries: [{ path: '/result', kind: 'file', mode: 0o644, data: '010203' }] };
      if (scenario === 'stdin replay') return request.stdin === undefined ? { ...done, needsStdin: true } : done;
      return request.responses.length === 2 ? done : { ...done, request: { url: 'https://example.test/repo', method: 'GET', headers: {}, body: '0102' } };
    });
    const options = { http: async () => ({ status: 200, headers: { key: 'value' }, body: encoder.encode('response') }) };
    const accepted = budget();
    assert.equal((await run(await fixture(), accepted, options)).exitCode, 0);
    assert.equal(accepted.live, 0);
    for (let deny = 1; deny <= accepted.calls; deny++) {
      const memory = budget(deny);
      await assert.rejects(run(await fixture(), memory, options), error => error === refusal);
      assert.equal(memory.live, 0, `${scenario} reservation ${deny}`);
      assert.equal(state.frees, state.allocations, 'completed WASM calls free input even when result admission fails');
      assert.equal(state.clears, state.executions);
    }
  });
}

test('bridge retires reservations and engine storage on malformed output', async t => {
  const state = engine(t, () => undefined);
  const memory = budget();
  assert.equal((await run(await fixture(), memory)).exitCode, 128);
  assert.equal(memory.live, 0);
  assert.equal(state.frees, state.allocations);
  assert.equal(state.clears, state.executions);
});

test('clean diff releases one full batch before starting the next', async () => {
  const { isCleanDiff } = await import('./clean-diff.js');
  const memory = budget();
  assert.equal(await isCleanDiff(await indexedFiles(33), '/repo', ['diff'], new AbortController().signal, memory), true);
  assert.equal(memory.live, 0);
});

test('JSON admission accounts for escaped text, UTF-8 and lone surrogates without serialization', async () => {
  const { jsonBytes, utf8Bytes } = await import('./memory.js');
  for (const text of ['', 'plain', '"\\\b\t\n\f\r\0\x01', 'é中😀', '\ud800', '\udc00', '\ud800x\udc00', '\ufeffname']) {
    const request = { cwd: text, args: [text], env: { [text]: text, missing: undefined }, entries: [], responses: [{ status: 200, headers: {}, body: text }] };
    assert.equal(jsonBytes(request), encoder.encode(JSON.stringify(request)).byteLength);
    assert.equal(utf8Bytes(text), encoder.encode(text).byteLength);
  }
});
