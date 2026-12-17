import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRubyWasi } from './wasi.js';

test('WASI argument storage counts UTF-8 bytes, including non-ASCII filenames', () => {
  const runtime = createRubyWasi({ args: ['ruby', '😀.rb'], env: [], runtime: new Map(), libraries: new Map(), call() { throw new Error('unexpected host call'); }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  runtime.wasiImport.args_sizes_get!(0, 4);
  assert.equal(new DataView(memory.buffer).getUint32(4, true), 13);
});

test('filesystem errors retain WASI errno instead of escaping as host exceptions', () => {
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(), call() { throw Object.assign(new Error('missing'), { code: 'ENOENT' }); }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  new Uint8Array(memory.buffer).set(new TextEncoder().encode('missing'), 32);
  assert.equal(runtime.wasiImport.path_filestat_get!(3, 1, 32, 7, 64), 44);
});

test('rename uses one host rename, never unlink followed by link', () => {
  const calls: unknown[] = [];
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(), call(op, ...args) { calls.push([op, ...args]); }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  new Uint8Array(memory.buffer).set(new TextEncoder().encode('oldnew'), 32);
  assert.equal(runtime.wasiImport.path_rename!(3, 32, 3, 3, 35, 3), 0);
  assert.deepEqual(calls, [['rename', '/old', '/new']]);
});

test('WASI stat timestamps do not overwrite the file size', () => {
  const timestamp = 1797007422955000000n;
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(),
    call() { return { ino: 1n, dev: 1n, attr: { type: 'file', size: 3n, nlink: 1n, atimeNs: timestamp, mtimeNs: timestamp, ctimeNs: timestamp } }; },
    operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  new Uint8Array(memory.buffer).set(new TextEncoder().encode('file'), 32);
  assert.equal(runtime.wasiImport.path_filestat_get!(3, 1, 32, 4, 64), 0);
  const view = new DataView(memory.buffer);
  assert.equal(view.getBigUint64(64 + 32, true), 3n);
  for (const offset of [40, 48, 56]) assert.equal(view.getBigUint64(64 + offset, true), timestamp);
});

test('runtime directories and open runtime files reject mutation', () => {
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(), call() { throw new Error('unexpected host call'); }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  new Uint8Array(memory.buffer).set(new TextEncoder().encode('created'), 32);
  assert.equal(runtime.wasiImport.path_create_directory!(5, 32, 7), 69);
  assert.equal(runtime.wasiImport.path_open!(5, 0, 32, 7, 1, 64n, 0n, 0, 64), 69);
});

test('directory entries can be replayed when a WASI buffer truncates an entry', () => {
  let next = 0;
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(), call(op) {
    if (op === 'directoryOpen') return 1;
    if (op === 'directoryNext') return next++ === 0 ? { name: 'hello', type: 'file' } : null;
    throw new Error(op);
  }, operations: 100, openFiles: 16 });
  const fd = runtime.fds[3]!;
  const first = fd.fd_readdir_single(0n);
  assert.deepEqual(fd.fd_readdir_single(0n), first);
  assert.equal(fd.fd_readdir_single(1n).dirent, null);
});

test('environment storage counts UTF-8 bytes', () => {
  const runtime = createRubyWasi({ args: [], env: ['NAME=café 😀'], runtime: new Map(), libraries: new Map(), call() {}, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  runtime.wasiImport.environ_sizes_get!(0, 4);
  assert.equal(new DataView(memory.buffer).getUint32(4, true), new TextEncoder().encode('NAME=café 😀').length + 1);
});

test('seeking before the beginning reports EINVAL so ZIP readers can retry from zero', () => {
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(), call(op) {
    if (op === 'open') return 1;
    if (op === 'fstat') return { attr: { size: 10n } };
    throw new Error(op);
  }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  new Uint8Array(memory.buffer).set(new TextEncoder().encode('archive.zip'), 32);
  assert.equal(runtime.wasiImport.path_open!(3, 1, 32, 11, 0, 2n, 0n, 0, 64), 0);
  const fd = new DataView(memory.buffer).getUint32(64, true);
  assert.equal(runtime.wasiImport.fd_seek!(fd, -65536n, 2, 80), 28);
});

test('timestamp syscalls forward nanoseconds, omitted fields, and symlink lookup flags', () => {
  const calls: unknown[] = [];
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(),
    call(op, ...args) { if (op === 'open') return 9; calls.push([op, ...args]); }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  new Uint8Array(memory.buffer).set(new TextEncoder().encode('file'), 32);
  assert.equal(runtime.wasiImport.path_filestat_set_times!(3, 1, 32, 4, 123n, 456n, 5), 0);
  assert.equal(runtime.wasiImport.path_filestat_set_times!(3, 0, 32, 4, 0n, 789n, 4), 0);
  assert.equal(runtime.wasiImport.path_open!(3, 1, 32, 4, 0, 2n, 0n, 0, 64), 0);
  const fd = new DataView(memory.buffer).getUint32(64, true);
  assert.equal(runtime.wasiImport.fd_filestat_set_times!(fd, 321n, 0n, 1), 0);
  assert.equal(runtime.wasiImport.fd_filestat_set_times!(3, 321n, 654n, 5), 0);
  assert.deepEqual(calls, [
    ['setTimes', '/file', { atimeNs: 123n, mtimeNs: 456n }, true],
    ['setTimes', '/file', { mtimeNs: 789n }, false],
    ['setTimes', 9, { atimeNs: 321n }, true],
    ['setTimes', '/', { atimeNs: 321n, mtimeNs: 654n }, true],
  ]);
  calls.length = 0;
  for (const flags of [3, 12, 16]) assert.equal(runtime.wasiImport.fd_filestat_set_times!(fd, 0n, 0n, flags), 28);
  assert.equal(calls.length, 0);
  const before = BigInt(Date.now()) * 1000000n;
  assert.equal(runtime.wasiImport.fd_filestat_set_times!(fd, 0n, 0n, 10), 0);
  const changes = (calls.at(0) as [string, number, { atimeNs: bigint; mtimeNs: bigint }])[2];
  assert.equal(changes.atimeNs, changes.mtimeNs);
  assert.ok(changes.atimeNs >= before && changes.atimeNs <= BigInt(Date.now()) * 1000000n);
  assert.equal(runtime.wasiImport.fd_filestat_set_times!(5, 0n, 0n, 10), 69);
  assert.equal(runtime.wasiImport.path_filestat_set_times!(5, 1, 32, 4, 0n, 0n, 10), 69);
  assert.equal(runtime.wasiImport.fd_filestat_set_times!(99, 0n, 0n, 10), 8);
});
