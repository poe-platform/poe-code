import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs';
import type { Diff3Limits, Diff3Options } from './contracts.js';
import { diff3DefaultLimits } from './behavior.js';
import { analyzeDiff3 } from './engine.js';
import { alignStoredPair } from './stored-alignment.js';
import { StoredWork } from './stored.js';

function fixture(limits: Partial<Diff3Limits> = {}, signal = new AbortController().signal) {
  const fs = createMemoryFuseFileSystem();
  return new StoredWork({ command: 'diff3', args: [], cwd: '/', env: {}, fs, signal,
    stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} },
  }, { ...diff3DefaultLimits, ...limits });
}

test('a long common prefix fits bounded alignment scratch without raising the cap', async t => {
  const work = fixture();
  try {
    const prefix = 'a\n'.repeat(4096);
    const base = await work.load(toByteSource(prefix + 'a\n'));
    const variant = await work.load(toByteSource(prefix + 'b\n'));
    const allocate = work.storage.allocate.bind(work.storage);
    let high = 0;
    t.mock.method(work.storage, 'allocate', (size: number) => {
      const start = allocate(size);
      high = Math.max(high, start + size);
      assert.ok(high <= 256 * 1024, `scratch end ${high} exceeds the unchanged cap`);
      return start;
    });
    const edits = await alignStoredPair(base, variant, {}, work);
    assert.equal(edits.length, 1);
    assert.deepEqual(await edits.get(0), { base: { start: 4096, end: 4097 }, variant: { start: 4096, end: 4097 } });
    assert.equal(work.peakGraphCells, 24 * (base.length + variant.length) + 20);
  } finally { await work.close(); }
});

for (const count of [99, 100, 101, 257]) test(`stored alignment preserves GNU context and offsets after ${count} common lines`, async () => {
  const prefix = 'r\n'.repeat(count);
  const cases: [string, string, Diff3Options][] = [
    [prefix + 'x\n', prefix + 'y\n', {}],
    [prefix, prefix + 'x\n', {}],
    [prefix + 'x\n', prefix, {}],
    [prefix + 'x', prefix + 'xy', {}],
    [prefix + 'x\n', prefix + 'x', {}],
    [prefix + 'r\nx\nr\nr\ns\n', prefix + 'r\nr\nx\nr\ns\n', {}],
    [prefix + 'y\nx\ns\n', prefix + 'x\ny\ns\n', {}],
    [prefix + 'x\r\nlast', prefix + 'x\nlast', { stripTrailingCR: true }],
    ['r\r\n'.repeat(count) + 'x\n', prefix + 'y\n', { stripTrailingCR: true }],
    ['x\n' + prefix, 'y\n' + prefix, {}],
    ['a'.repeat(16384) + '\n' + prefix + 'x\n', 'a'.repeat(16384) + '\n' + prefix + 'y\n', {}],
    ['a'.repeat(16383) + '\n' + prefix + 'x\n', 'a'.repeat(16383) + '\n' + prefix + 'y\n', {}],
  ];
  for (const [base, variant, options] of cases) {
    const work = fixture();
    try {
      const a = await work.load(toByteSource(base)), b = await work.load(toByteSource(variant));
      const actual = [];
      for await (const edit of await alignStoredPair(a, b, options, work)) actual.push(edit);
      const expected = analyzeDiff3({ base: Buffer.from(base), left: Buffer.from(variant), right: Buffer.from(base) }, {}, options);
      assert.deepEqual(actual, expected.leftEdits, JSON.stringify([base, variant, options]));
    } finally { await work.close(); }
  }
});

test('original graph admission rejects a long prefix before scanning it', async t => {
  const work = fixture({ graphCells: 24 * 514 + 15 });
  try {
    const base = await work.load(toByteSource('a\n'.repeat(256) + 'x\n'));
    const variant = await work.load(toByteSource('a\n'.repeat(256) + 'y\n'));
    const reads = t.mock.method(base.data, 'read');
    await assert.rejects(alignStoredPair(base, variant, {}, work), { code: 'LIMIT', resource: 'graphCells' });
    assert.equal(reads.mock.callCount(), 0);
    assert.equal(work.graphCells, 0);
  } finally { await work.close(); }
});

test('prefix scanning uses bounded blocks and observes cancellation before the next block', async t => {
  const controller = new AbortController(), work = fixture({}, controller.signal);
  try {
    const base = await work.load(toByteSource('a\n'.repeat(16384) + 'x\n'));
    const variant = await work.load(toByteSource('a\n'.repeat(16384) + 'y\n'));
    const read = base.data.read.bind(base.data);
    const reads = t.mock.method(base.data, 'read', async (offset: number, size: number) => {
      assert.equal(offset, 8);
      assert.equal(size, 16384);
      const bytes = await read(offset, size);
      controller.abort(false);
      return bytes;
    });
    await assert.rejects(alignStoredPair(base, variant, {}, work), error => error === false || (error instanceof Error && 'code' in error && error.code === 'CANCELLED'));
    assert.equal(reads.mock.callCount(), 1);
    assert.equal(work.graphCells, 0);
  } finally { await work.close(); }
});

for (const budget of [2000, 3000, 4561, 4562]) test(`finite work budget ${budget} preserves the original accounting`, async () => {
  const work = fixture({ work: budget });
  try {
    const base = await work.load(toByteSource('a\n'.repeat(256) + 'x\n'));
    const variant = await work.load(toByteSource('a\n'.repeat(256) + 'y\n'));
    assert.equal(work.work, 1028);
    if (budget < 4562) {
      await assert.rejects(alignStoredPair(base, variant, {}, work), { code: 'LIMIT', resource: 'work' });
      assert.equal(work.work, budget);
      assert.equal(work.graphCells, 0);
    } else {
      const edits = await alignStoredPair(base, variant, {}, work);
      assert.deepEqual(await edits.get(0), { base: { start: 256, end: 257 }, variant: { start: 256, end: 257 } });
      assert.equal(work.work, 4562);
      assert.equal(work.peakGraphCells, 12356);
    }
  } finally { await work.close(); }
});
