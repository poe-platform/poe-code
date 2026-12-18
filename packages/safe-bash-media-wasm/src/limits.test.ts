import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mediaWasmLimits } from '../dist/options.js';

test('memory admission uses whole Wasm pages within the compiled memory range', () => {
  assert.equal(mediaWasmLimits({ memoryBytes: 32 * 1024 * 1024 }).memoryBytes, 32 * 1024 * 1024);
  assert.equal(mediaWasmLimits({ memoryBytes: 512 * 1024 * 1024 }).memoryBytes, 512 * 1024 * 1024);
  for (const memoryBytes of [0, -1, 65536, 32 * 1024 * 1024 + 1, 513 * 1024 * 1024, Infinity, NaN]) {
    assert.throws(() => mediaWasmLimits({ memoryBytes }), RangeError);
  }
});

test('operation, file, stream and time limits reject invalid budgets', () => {
  for (const name of ['maxInputBytes', 'maxOutputBytes', 'maxFileBytes', 'maxOpenFiles', 'maxOperations', 'timeoutMs'] as const) {
    for (const value of [0, -1, 0.5, Infinity, NaN]) assert.throws(() => mediaWasmLimits({ [name]: value }), RangeError);
  }
});

test('unsupported limits cannot silently bypass the caller budget', () => {
  for (const name of ['maxMemoryBytes', 'maxDecodedBytes', 'maxSamples']) {
    assert.throws(() => mediaWasmLimits({ [name]: 1 }), /Unknown media limit/);
  }
});
