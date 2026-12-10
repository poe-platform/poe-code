import assert from 'node:assert/strict';
import { test } from 'node:test';
import { newQuickJSAsyncWASMModuleFromVariant, newVariant } from 'quickjs-emscripten-core';
import { QuickJSAsyncFFI } from '@jitl/quickjs-ng-wasmfile-release-asyncify/ffi';
import loader from '#node-engine';
import wasmModule from '#node-wasm';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './commands/node/index.js';

test('caught guest heap exhaustion fails the invocation without poisoning the next one', async () => {
  const command = createNodeCommand({ limits: { memoryBytes: 16 * 1024 * 1024 } });
  const fs = createMemoryFuseFileSystem();
  try {
    for (const source of [
      `try { const retained=[]; for(let i=0;i<100;i++)retained.push(new Uint8Array(1024*1024)); } catch(e) {} console.log('escaped');`,
      `console.log(42);`,
    ]) {
      let stdout = '', stderr = '';
      const result = await command.execute({
        command: 'node', args: ['-e', source], fs, cwd: '/', env: {}, signal: new AbortController().signal,
        stdin: toByteSource(''), stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
        stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
      });
      if (source.startsWith('try')) {
        assert.equal(result.exitCode, 1);
        assert.equal(stdout, '');
        assert.match(stderr, /out of memory/i);
      } else {
        assert.equal(result.exitCode, 0, stderr);
        assert.equal(stdout, '42\n');
      }
    }
  } finally { await fs.destroy(); }
});

test('NG wrapper-owned ArrayBuffers transfer, grow, shrink and release with the correct allocator', async () => {
  const engine = await newQuickJSAsyncWASMModuleFromVariant(newVariant({
    type: 'async', importFFI: async () => QuickJSAsyncFFI, importModuleLoader: async () => loader,
  }, { wasmModule }));
  const vm = engine.newContext();
  try {
    const buffer = vm.newArrayBuffer(Uint8Array.of(0, 255, 128, 42).buffer);
    vm.setProp(vm.global, 'buffer', buffer); buffer.dispose();
    const result = vm.unwrapResult(await vm.evalCodeAsync(`
      const expanded = buffer.transfer(8);
      const bytes = new Uint8Array(expanded);
      const summary = [buffer.byteLength, ...bytes];
      const shrunk = expanded.transfer(2);
      summary.push(expanded.byteLength, ...new Uint8Array(shrunk));
      shrunk.transfer(0); summary.push(shrunk.byteLength);
      summary;
    `));
    try { assert.deepEqual(vm.dump(result), [0, 0, 255, 128, 42, 0, 0, 0, 0, 0, 0, 255, 0]); }
    finally { result.dispose(); }
  } finally { vm.dispose(); }
});

test('NG binary JSON buffers preserve values after allocator-backed transfer', async () => {
  const engine = await newQuickJSAsyncWASMModuleFromVariant(newVariant({
    type: 'async', importFFI: async () => QuickJSAsyncFFI, importModuleLoader: async () => loader,
  }, { wasmModule }));
  const vm = engine.newContext();
  try {
    const value = vm.unwrapResult(await vm.evalCodeAsync(`({text:'café 😀', integer:42n, bytes:new Uint8Array([0,255,128])})`));
    const encoded = vm.encodeBinaryJSON(value); value.dispose();
    vm.setProp(vm.global, 'encoded', encoded); encoded.dispose();
    const resized = vm.unwrapResult(await vm.evalCodeAsync(`
      const size=encoded.byteLength;
      const moved=encoded.transfer(size+32);
      if(encoded.byteLength!==0)throw new Error('buffer was not detached');
      moved.slice(0,size);
    `));
    const restored = vm.decodeBinaryJSON(resized); resized.dispose();
    vm.setProp(vm.global, 'restored', restored); restored.dispose();
    const result = vm.unwrapResult(await vm.evalCodeAsync(`JSON.stringify([restored.text,String(restored.integer),...restored.bytes])`));
    try { assert.equal(vm.getString(result), '["café 😀","42",0,255,128]'); }
    finally { result.dispose(); }
  } finally { vm.dispose(); }
});
