import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createRubyWasi } from './wasi.js';

test('relative WASI operations use the opened directory after its old pathname is replaced', () => {
  const directory = { ino: 1n, dev: 1n, attr: { type: 'directory', size: 0n } };
  const original = { ino: 2n, dev: 1n, attr: { type: 'file', size: 8n } };
  const replacement = { ino: 3n, dev: 1n, attr: { type: 'file', size: 5n } };
  let renamed = false;
  const runtime = createRubyWasi({ args: [], env: [], runtime: new Map(), libraries: new Map(),
    call(op, ...args) {
      if (op === 'directoryOpen') return 42;
      if (op === 'rename') { renamed = true; return; }
      if (op === 'stat') {
        if (args[0] === '/old') return directory;
        if (args[0] === '/old/file') return renamed ? replacement : original;
        assert.deepEqual(args[0], { directory: 42, path: 'file' });
        return original;
      }
      throw new Error(op);
    }, operations: 100, openFiles: 16 });
  const memory = new WebAssembly.Memory({ initial: 1 });
  runtime.initialize({ exports: { memory } });
  new Uint8Array(memory.buffer).set(new TextEncoder().encode('oldmovedfile'), 32);
  assert.equal(runtime.wasiImport.path_open!(3, 1, 32, 3, 2, 2n, 0n, 0, 64), 0);
  const view = new DataView(memory.buffer);
  const fd = view.getUint32(64, true);
  assert.equal(runtime.wasiImport.path_filestat_get!(fd, 1, 40, 4, 128), 0);
  assert.equal(view.getBigUint64(160, true), 8n);
  assert.equal(runtime.wasiImport.path_rename!(3, 32, 3, 3, 35, 5), 0);
  assert.equal(runtime.wasiImport.path_filestat_get!(fd, 1, 40, 4, 128), 0);
  assert.equal(view.getBigUint64(160, true), 8n);
});
