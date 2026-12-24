import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { limitTypstMemory } from './wasm.js';

test('the packaged rasterizer interrupts pixel rendering through its WASM checkpoints', async () => {
  const runtime = await import(new URL('../dist/runtime/raster.mjs', import.meta.url).href);
  const bytes = await readFile(new URL('../dist/runtime/raster.wasm', import.meta.url));
  const imports = runtime.createImports();
  const predicate = '__wbg_instanceof_Uint8Array_2b3bbecd033d19f6';
  const original = imports.wbg[predicate];
  const reason = new Error('cancel rasterization');
  let rendering = false, checks = 0;
  imports.wbg[predicate] = (value: number) => {
    if (rendering && ++checks === 3) throw reason;
    return value === -1 ? 0 : original(value);
  };
  const module = await WebAssembly.compile(limitTypstMemory(bytes, 16 * 1024 * 1024));
  runtime.initialize(new WebAssembly.Instance(module, imports), module);
  const raster = new runtime.Rasterizer('<svg xmlns="http://www.w3.org/2000/svg" width="500" height="500"><rect width="500" height="500" fill="blue"/></svg>');
  rendering = true;
  assert.throws(() => raster.render(), error => error === reason);
  assert.equal(checks, 3);
  // An interrupted Rust borrow cannot be freed through wasm-bindgen. The
  // command discards its entire worker and WASM instance after cancellation.
});
