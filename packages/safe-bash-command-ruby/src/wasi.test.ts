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

test('append positioned writes preserve the descriptor cursor and flag changes reach the retained handle', () => {
  let content = 'abc';
  let append = true;
  let hostPosition = 0;
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(), call(op, ...args) {
    if (op === 'open') return 1;
    if (op === 'setAppend') { append = args[1]; return; }
    if (op === 'position') return hostPosition;
    if (op === 'write') {
      const text = new TextDecoder().decode(args[1]);
      const offset = append ? content.length : args[2];
      assert.equal(append ? args[2] : typeof args[2], append ? null : 'number');
      content = content.slice(0, offset) + text + content.slice(offset + text.length);
      hostPosition = offset + text.length;
      return text.length;
    }
    throw new Error(op);
  }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  new Uint8Array(memory.buffer).set(new TextEncoder().encode('file'), 32);
  assert.equal(runtime.wasiImport.path_open!(3, 1, 32, 4, 0, 66n, 0n, 1, 64), 0);
  const fd = new DataView(memory.buffer).getUint32(64, true);
  const file = runtime.fds[fd]!;
  assert.equal(file.fd_seek(1n, 0).ret, 0);
  assert.deepEqual(file.fd_pwrite(Uint8Array.of(88), 0n), { ret: 0, nwritten: 1 });
  assert.equal(content, 'abcX');
  assert.equal(file.fd_tell().offset, 1n);
  assert.equal(runtime.wasiImport.fd_fdstat_set_flags!(fd, 4), 0);
  assert.equal(file.fd_fdstat_get().fdstat!.fs_flags, 4);
  assert.deepEqual(file.fd_pwrite(Uint8Array.of(89), 0n), { ret: 0, nwritten: 1 });
  assert.equal(file.fd_tell().offset, 1n);
  assert.deepEqual(file.fd_write(Uint8Array.of(90)), { ret: 0, nwritten: 1 });
  assert.equal(content, 'YZcX');
  assert.equal(file.fd_tell().offset, 2n);
  assert.equal(runtime.wasiImport.fd_fdstat_set_flags!(fd, 1), 0);
  assert.deepEqual(file.fd_write(Uint8Array.of(33)), { ret: 0, nwritten: 1 });
  assert.equal(content, 'YZcX!');
  assert.equal(file.fd_tell().offset, 5n);
  assert.equal(runtime.wasiImport.fd_fdstat_set_flags!(fd, 32), 28);
  assert.equal(file.fd_fdstat_get().fdstat!.fs_flags, 1);
});

test('saved directory cookies support backward and forward seeking without buffering the listing', () => {
  let next = 0;
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(), call(op) {
    if (op === 'directoryOpen') return 1;
    if (op === 'directoryRewind') { next = 0; return; }
    if (op === 'directoryNext') return next < 5 ? { name: String(next++), type: 'file' } : null;
    throw new Error(op);
  }, operations: 100, openFiles: 16 });
  const fd = runtime.fds[3]!;
  const entries = [0n, 1n, 2n, 3n, 4n].map(cookie => fd.fd_readdir_single(cookie));
  assert.ok(entries.every(entry => entry.ret === 0 && entry.dirent !== null));
  assert.deepEqual(fd.fd_readdir_single(1n), entries[1]);
  assert.deepEqual(fd.fd_readdir_single(4n), entries[4]);
  assert.deepEqual(fd.fd_readdir_single(0n), entries[0]);
  assert.deepEqual(fd.fd_readdir_single(0n), entries[0]);
  assert.deepEqual(fd.fd_readdir_single(2n), entries[2]);
  assert.deepEqual(fd.fd_readdir_single(1000000000000000000n), { ret: 0, dirent: null });
  assert.deepEqual(fd.fd_readdir_single(-1n), { ret: 28, dirent: null });
});

test('synchronous descriptor flags flush writes and reads, and failed flag changes preserve state', () => {
  const calls: unknown[] = [];
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(), call(op, ...args) {
    if (op === 'open') return 1;
    if (op === 'setAppend') throw Object.assign(new Error('unsupported'), { code: 'ENOTSUP' });
    calls.push([op, ...args]);
    if (op === 'write') return args[1].length;
    if (op === 'read') return Uint8Array.of(88);
    if (op === 'sync') return;
    throw new Error(op);
  }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  new Uint8Array(memory.buffer).set(new TextEncoder().encode('file'), 32);
  assert.equal(runtime.wasiImport.path_open!(3, 1, 32, 4, 0, 66n, 0n, 0, 64), 0);
  const fd = new DataView(memory.buffer).getUint32(64, true);
  const file = runtime.fds[fd]!;
  assert.equal(runtime.wasiImport.fd_fdstat_set_flags!(fd, 2 | 8), 0);
  assert.deepEqual(file.fd_pwrite(Uint8Array.of(88), 0n), { ret: 0, nwritten: 1 });
  assert.deepEqual(file.fd_pread(1, 0n), { ret: 0, data: Uint8Array.of(88) });
  assert.deepEqual(calls, [['write', 1, Uint8Array.of(88), 0], ['sync', 1, true], ['sync', 1, true], ['read', 1, 1, 0]]);
  calls.length = 0;
  assert.equal(runtime.wasiImport.fd_fdstat_set_flags!(fd, 16), 0);
  assert.equal(file.fd_write(Uint8Array.of(89)).nwritten, 1);
  assert.deepEqual(calls, [['write', 1, Uint8Array.of(89), 0], ['sync', 1, false]]);
  assert.equal(runtime.wasiImport.fd_fdstat_set_flags!(fd, 1), 58);
  assert.equal(file.fd_fdstat_get().fdstat!.fs_flags, 16);
  assert.equal(file.fd_tell().offset, 1n);
});

test('directory seeking preserves host entry limits and translates their errors', () => {
  let next = 0;
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(), call(op) {
    if (op === 'directoryOpen') return 1;
    if (op === 'directoryNext') {
      if (++next > 2) throw Object.assign(new Error('directory limit'), { code: 'EFBIG' });
      return { name: String(next), type: 'file' };
    }
    throw new Error(op);
  }, operations: 100, openFiles: 16 });
  runtime.initialize({ exports: { memory: new WebAssembly.Memory({ initial: 1 }) } });
  assert.equal(runtime.wasiImport.fd_readdir!(3, 32, 64, 1000000000000000000n, 0), 22);
  assert.equal(next, 3);
});
