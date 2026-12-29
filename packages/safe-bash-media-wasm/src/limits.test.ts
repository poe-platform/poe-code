import assert from 'node:assert/strict';
import { test } from 'node:test';
import { mediaWasmLimits } from '../dist/options.js';

test('omitted policies impose no quotas or deadline', () => {
  assert.deepEqual(mediaWasmLimits(), {
    memoryBytes: 256 * 1024 * 1024,
    maxInputBytes: Infinity,
    maxOutputBytes: Infinity,
    maxFileBytes: Infinity,
    maxOpenFiles: Infinity,
    maxDirectoryEntries: Infinity,
    maxOperations: Infinity,
    timeoutMs: Infinity,
  });
});

test('memory admission uses whole Wasm pages within the compiled memory range', () => {
  assert.equal(mediaWasmLimits({ memoryBytes: 32 * 1024 * 1024 }).memoryBytes, 32 * 1024 * 1024);
  assert.equal(mediaWasmLimits({ memoryBytes: 512 * 1024 * 1024 }).memoryBytes, 256 * 1024 * 1024);
  assert.equal(mediaWasmLimits({ memoryBytes: Infinity }).memoryBytes, 256 * 1024 * 1024);
  assert.equal(mediaWasmLimits({}, 512 * 1024 * 1024).memoryBytes, 512 * 1024 * 1024);
  assert.equal(mediaWasmLimits({ memoryBytes: Infinity }, 128 * 1024 * 1024).memoryBytes, 128 * 1024 * 1024);
  assert.equal(mediaWasmLimits({ memoryBytes: 32 * 1024 * 1024 }, 128 * 1024 * 1024).memoryBytes, 32 * 1024 * 1024);
  for (const memoryBytes of [0, -1, 65536, 32 * 1024 * 1024 + 1, 513 * 1024 * 1024, NaN]) {
    assert.throws(() => mediaWasmLimits({ memoryBytes }), RangeError);
  }
});

test('operation, file, stream and time limits reject invalid budgets', () => {
  for (const name of ['maxInputBytes', 'maxOutputBytes', 'maxFileBytes', 'maxOpenFiles', 'maxDirectoryEntries', 'maxOperations', 'timeoutMs'] as const) {
    assert.equal(mediaWasmLimits({ [name]: Infinity })[name], Infinity);
    assert.equal(mediaWasmLimits({ [name]: 1 })[name], 1);
    for (const value of [0, -1, 0.5, NaN]) assert.throws(() => mediaWasmLimits({ [name]: value }), RangeError);
  }
});

test('unsupported limits cannot silently bypass the caller budget', () => {
  for (const name of ['maxMemoryBytes', 'maxDecodedBytes', 'maxSamples']) {
    assert.throws(() => mediaWasmLimits({ [name]: 1 }), /Unknown media limit/);
  }
});
