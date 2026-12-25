import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interruptDuckdbLoops } from './wasm.js';

test('captures the Arrow C record batch before dictionary messages are omitted', () => {
  const predicate = [...new TextEncoder().encode('duckdb_web_test_platform_feature')];
  const exported = [...new TextEncoder().encode('_ZN5arrow17ImportRecordBatchEP10ArrowArrayNSt3__210shared_ptrINS_6SchemaEEE')];
  const sections = [
    [1, 2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 3, 0x7f, 0x7f, 0x7f, 0],
    [2, 1, 3, 101, 110, 118, predicate.length, ...predicate, 0, 0],
    [3, 1, 1],
    [7, 1, exported.length, ...exported, 0, 1],
    [10, 1, 2, 0, 0x0b],
  ];
  const original = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
    ...sections.flatMap(([id, ...body]) => [id!, body.length, ...body])]);
  assert.ok(WebAssembly.validate(original));
  const bytes = interruptDuckdbLoops(original);
  assert.ok(WebAssembly.validate(bytes));
  const calls: number[] = [];
  const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: {
    duckdb_web_test_platform_feature: (feature: number) => { calls.push(feature); return 0; },
  } });
  (instance.exports._ZN5arrow17ImportRecordBatchEP10ArrowArrayNSt3__210shared_ptrINS_6SchemaEEE as (result: number, array: number, schema: number) => void)(64, 1024, 2048);
  assert.deepEqual(calls, [~(1024 | 1)]);
});
