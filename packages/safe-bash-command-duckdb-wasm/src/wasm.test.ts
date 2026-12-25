import assert from 'node:assert/strict';
import { test } from 'node:test';
import { interruptDuckdbLoops } from './wasm.js';

test('captures the C Arrow schema before upstream import drops map metadata', () => {
  const predicate = [...new TextEncoder().encode('duckdb_web_test_platform_feature')];
  const exported = [...new TextEncoder().encode('_ZN5arrow12ImportSchemaEP11ArrowSchema')];
  const sections = [
    [1, 2, 0x60, 1, 0x7f, 1, 0x7f, 0x60, 2, 0x7f, 0x7f, 0],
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
  (instance.exports._ZN5arrow12ImportSchemaEP11ArrowSchema as (result: number, schema: number) => void)(64, 1024);
  assert.deepEqual(calls, [~1024]);
});

for (const imported of ['duckdb_web_test_platform_feature', 'getTempRet0']) {
  test(`interrupts an otherwise infinite native loop through ${imported}`, () => {
    const parameter = imported === 'duckdb_web_test_platform_feature';
    const name = [...new TextEncoder().encode(imported)];
    const sections = [
      [1, 2, 0x60, ...(parameter ? [1, 0x7f] : [0]), 1, 0x7f, 0x60, 0, 1, 0x7f],
      // Include an imported global so the private fuel counter cannot alias it.
      [2, 2, 3, 101, 110, 118, name.length, ...name, 0, 0, 3, 101, 110, 118, 1, 103, 3, 0x7f, 0],
      [3, 1, 1],
      [7, 1, 2, 103, 111, 0, 1],
      [10, 1, 9, 0, 3, 0x40, 0x0c, 0, 0x0b, 0x41, 0, 0x0b],
    ];
    const original = new Uint8Array([0, 97, 115, 109, 1, 0, 0, 0,
      ...sections.flatMap(([id, ...body]) => [id!, body.length, ...body])]);
    assert.ok(WebAssembly.validate(original));
    const bytes = interruptDuckdbLoops(original);
    assert.ok(WebAssembly.validate(bytes));
    const reason = new Error('native checkpoint'), calls: number[][] = [];
    const instance = new WebAssembly.Instance(new WebAssembly.Module(bytes), { env: {
      g: 123,
      [imported]: (...args: number[]) => { calls.push(args); throw reason; },
    } });
    assert.throws(() => (instance.exports.go as () => number)(), error => error === reason);
    assert.deepEqual(calls, [parameter ? [-1] : []]);
  });
}
