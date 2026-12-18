import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs';
import type { CommandContext } from 'safe-bash-contracts';
import { Budget } from './budget.js';
import { diff3DefaultLimits } from './behavior.js';
import { equalLines } from './comparison.js';
import type { Diff3Options } from './contracts.js';
import { equalStoredLines, storedLine, StoredWork } from './stored.js';

function context(): CommandContext {
  return { command: 'diff3', args: [], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write() {} }, stderr: { async write() {} } };
}

for (const available of [1, 2, 64]) test(`pure equality admits work before scanning with ${available} units`, () => {
  const budget = new Budget({ work: available });
  let scans = 0;
  const bytes = new Proxy(new Uint8Array(64).fill(120), {
    get(target, key) {
      if (typeof key === 'string' && Number.isInteger(Number(key))) scans++;
      return Reflect.get(target, key, target);
    }
  });
  try {
    assert.throws(() => equalLines({ bytes, terminated: false },
      { bytes: new Uint8Array(64).fill(120), terminated: false }, {}, budget), { code: 'LIMIT', resource: 'work' });
    assert.equal(scans, available - 1);
    assert.equal(budget.work, available);
  } finally { budget.dispose(); }
});

test('pure equality stops on the first mismatch with only its byte work available', () => {
  const budget = new Budget({ work: 2 });
  const left = new Uint8Array(64).fill(120), right = left.slice();
  right[0] = 121;
  try {
    assert.equal(equalLines({ bytes: left, terminated: false }, { bytes: right, terminated: false }, {}, budget), false);
    assert.equal(budget.work, 2);
  } finally { budget.dispose(); }
});

for (const size of [64, 16385]) test(`stored equality admits each block before reading ${size} bytes`, async t => {
  const work = new StoredWork(context(), { ...diff3DefaultLimits, work: 1000000 });
  const admittedBytes = size === 64 ? 0 : 16384;
  try {
    const a = await storedLine(await work.load(toByteSource('x'.repeat(size))), 0);
    const b = await storedLine(await work.load(toByteSource('x'.repeat(size))), 0);
    work.step(work.limits.work - work.work - 1 - admittedBytes);
    const left = t.mock.method(a.document.data, 'read'), right = t.mock.method(b.document.data, 'read');
    await assert.rejects(equalStoredLines(a, b, {}, work), { code: 'LIMIT', resource: 'work' });
    for (const read of [left, right]) {
      assert.deepEqual(read.mock.calls.map(call => call.arguments), admittedBytes ? [[8, admittedBytes]] : []);
    }
    assert.equal(work.work, work.limits.work);
  } finally { await work.close(); }
  assert.equal(work.retainedBytes, 0);
  assert.equal(work.tokens, 0);
  assert.equal(work.graphCells, 0);
});

const cases: readonly [string, string, string, Diff3Options, boolean][] = [
  ['equal', 'x'.repeat(64), 'x'.repeat(64), {}, true],
  ['first byte mismatch', 'x'.repeat(64), 'y' + 'x'.repeat(63), {}, false],
  ['last byte mismatch', 'x'.repeat(64), 'x'.repeat(63) + 'y', {}, false],
  ['CR stripping', 'same\r\n', 'same\n', { stripTrailingCR: true }, true],
  ['CR retained', 'same\r\n', 'same\n', {}, false],
  ['unterminated CR retained', 'same\r', 'same', { stripTrailingCR: true }, false],
  ['termination mismatch', 'same\n', 'same', {}, false],
  ['block boundary equality', 'x'.repeat(16385), 'x'.repeat(16385), {}, true],
  ['block boundary mismatch', 'x'.repeat(16385), 'x'.repeat(16384) + 'y', {}, false]
];

for (const [name, left, right, options, expected] of cases) test(`exact pure and stored equality: ${name}`, async () => {
  const budget = new Budget({ work: 1000000 }), work = new StoredWork(context(), { ...diff3DefaultLimits, work: 1000000 });
  try {
    assert.equal(equalLines({ bytes: new TextEncoder().encode(left), terminated: left.endsWith('\n') },
      { bytes: new TextEncoder().encode(right), terminated: right.endsWith('\n') }, options, budget), expected);
    const a = await storedLine(await work.load(toByteSource(left)), 0);
    const b = await storedLine(await work.load(toByteSource(right)), 0);
    assert.equal(await equalStoredLines(a, b, options, work), expected);
  } finally { budget.dispose(); await work.close(); }
});

test('stored mismatch does not read a subsequent block', async t => {
  const work = new StoredWork(context(), diff3DefaultLimits);
  try {
    const a = await storedLine(await work.load(toByteSource('x'.repeat(16385))), 0);
    const b = await storedLine(await work.load(toByteSource('y' + 'x'.repeat(16384))), 0);
    const left = t.mock.method(a.document.data, 'read'), right = t.mock.method(b.document.data, 'read');
    assert.equal(await equalStoredLines(a, b, {}, work), false);
    for (const read of [left, right]) assert.deepEqual(read.mock.calls.map(call => call.arguments), [[8, 16384]]);
  } finally { await work.close(); }
});
