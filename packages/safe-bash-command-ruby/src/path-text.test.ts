import assert from 'node:assert/strict';
import { test } from 'node:test';
import { File } from '@bjorn3/browser_wasi_shim';
import { createRubyWasi } from './wasi.js';

const names = ['\uFEFFmarked', '\uFEFF\uFEFFmarked', 'in\uFEFFterior', 'café-漢-😀', './\uFEFFmarked'];

for (const name of names) {
  test(`WASI preserves path text ${JSON.stringify(name)} in every path handler`, async t => {
    const calls: unknown[][] = [];
    const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(),
      call(op, ...args) {
        calls.push([op, ...args]);
        if (op === 'open') return 1;
        if (op === 'stat') return { ino: 1n, dev: 1n, attr: { type: 'file', size: 15n } };
        if (op === 'readlink') return name;
      }, operations: 100, openFiles: 16 });
    const memory = new WebAssembly.Memory({ initial: 1 });
    runtime.initialize({ exports: { memory } });
    const source = new TextEncoder().encode(name), target = new TextEncoder().encode(name + '-target');
    new Uint8Array(memory.buffer).set(source, 32);
    new Uint8Array(memory.buffer).set(target, 128);
    const path = '/' + name, destination = path + '-target';
    for (const [operation, args, expected] of [
      ['path_create_directory', [3, 32, source.length], ['mkdir', path]],
      ['path_remove_directory', [3, 32, source.length], ['rmdir', path]],
      ['path_unlink_file', [3, 32, source.length], ['rm', path]],
      ['path_filestat_get', [3, 1, 32, source.length, 256], ['stat', path]],
      ['path_filestat_set_times', [3, 1, 32, source.length, 123n, 456n, 5], ['setTimes', path, { atimeNs: 123n, mtimeNs: 456n }, true]],
      ['path_open', [3, 1, 32, source.length, 0, 2n, 0n, 0, 256], ['open', path, 0, 0o666]],
      ['path_readlink', [3, 32, source.length, 256, 128, 512], ['readlink', path]],
      ['path_rename', [3, 32, source.length, 3, 128, target.length], ['rename', path, destination]],
      ['path_link', [3, 0, 32, source.length, 3, 128, target.length], ['link', path, destination]],
      ['path_symlink', [32, source.length, 3, 128, target.length], ['symlink', name, destination]],
    ] as const) {
      await t.test(operation, () => {
        calls.length = 0;
        assert.equal(runtime.wasiImport[operation]!(...args), 0);
        assert.deepEqual(calls.slice(), [expected]);
        if (operation === 'path_readlink') {
          assert.equal(new DataView(memory.buffer).getUint32(512, true), source.length);
          assert.deepEqual(new Uint8Array(memory.buffer, 256, source.length), source);
        }
      });
    }
  });
}

test('library paths preserve leading U+FEFF through the inherited directory implementation', () => {
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(),
    libraries: new Map([['marked', new File(Uint8Array.of(1))], ['\uFEFFmarked', new File(Uint8Array.of(2, 3))]]),
    call() { throw new Error('unexpected host call'); }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  const path = new TextEncoder().encode('\uFEFFmarked');
  new Uint8Array(memory.buffer).set(path, 32);
  assert.equal(runtime.wasiImport.path_filestat_get!(5, 1, 32, path.length, 128), 0);
  assert.equal(new DataView(memory.buffer).getBigUint64(160, true), 2n);
  assert.equal(runtime.wasiImport.path_open!(5, 1, 32, path.length, 0, 2n, 0n, 0, 256), 0);
  const fd = new DataView(memory.buffer).getUint32(256, true);
  assert.deepEqual(runtime.fds[fd]!.fd_read(10).data, Uint8Array.of(2, 3));
});
