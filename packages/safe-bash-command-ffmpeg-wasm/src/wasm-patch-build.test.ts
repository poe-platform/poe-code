import assert from 'node:assert/strict';
import { test } from 'node:test';
import { restoreWasm } from './wasm-patch.js';
// @ts-expect-error Build-only JavaScript has no runtime declarations.
import { createWasmPatch } from '../scripts/wasm-patch.mjs';

test('builds a compact patch that preserves inserted, reordered and changed binary data', async () => {
  const base = Uint8Array.from({ length: 8192 }, (_, index) => (index * 31 + (index >>> 4)) & 255);
  const target = Buffer.concat([Buffer.from([0, 97, 115, 109]), base.subarray(4096), base.subarray(0, 4096), Buffer.from('new trailing data')]);
  target[200] = target[200]! ^ 0xff;
  const patch = await createWasmPatch(base, target);
  assert.ok(patch.length < target.length / 4);
  assert.deepEqual(Buffer.from(await restoreWasm(base, patch)), target);
});
