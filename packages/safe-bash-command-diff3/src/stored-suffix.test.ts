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

test('a first-line edit with a long matching suffix fits bounded alignment scratch', async t => {
  const work = fixture();
  try {
    const suffix = 'a\n'.repeat(4096);
    const base = await work.load(toByteSource('a\n' + suffix));
    const variant = await work.load(toByteSource('b\n' + suffix));
    const allocate = work.storage.allocate.bind(work.storage);
    t.mock.method(work.storage, 'allocate', (size: number) => {
      const start = allocate(size);
      assert.ok(start + size <= 256 * 1024, `scratch end ${start + size} exceeds the unchanged cap`);
      return start;
    });
    const edits = await alignStoredPair(base, variant, {}, work);
    assert.equal(edits.length, 1);
    assert.deepEqual(await edits.get(0), { base: { start: 0, end: 1 }, variant: { start: 0, end: 1 } });
    assert.equal(work.peakGraphCells, 24 * (base.length + variant.length) + 20);
  } finally { await work.close(); }
});

for (const count of [100, 101, 102, 201, 257]) test(`stored alignment preserves context before ${count} matching suffix lines`, async () => {
  const suffix = 'r\n'.repeat(count);
  const cases: [string, string, Diff3Options][] = [
    ['x\n' + suffix, 'y\n' + suffix, {}],
    [suffix, 'x\n' + suffix, {}],
    ['x\n' + suffix, suffix, {}],
    ['x\ny\n' + suffix, 'z\n' + suffix, {}],
    ['x\n' + suffix + 'partial', 'y\n' + suffix + 'partial', {}],
    ['x\n' + suffix + 'partial', 'y\n' + suffix + 'partial\n', {}],
    ['x\r\n' + suffix, 'x\n' + suffix, {}],
    ['x\r\n' + suffix, 'x\n' + suffix, { stripTrailingCR: true }],
    ['r\r\n'.repeat(count) + 'x\n' + suffix, suffix + 'y\n' + suffix, { stripTrailingCR: true }],
    ['r\nx\nr\nr\ns\n' + suffix, 'r\nr\nx\nr\ns\n' + suffix, {}],
    ['y\nx\ns\n' + suffix, 'x\ny\ns\n' + suffix, {}],
    [suffix + 'x\n' + suffix, suffix + 'y\n' + suffix, {}],
    ['x\nr\n' + suffix, 'x\n' + suffix, {}],
    ['x\n' + suffix, 'x\nr\n' + suffix, {}],
    ['x' + suffix, 'xy' + suffix, {}],
    ['x\n' + suffix + 'a'.repeat(16383), 'y\n' + suffix + 'a'.repeat(16383), {}],
    ['x\n' + suffix + 'a'.repeat(16384), 'y\n' + suffix + 'a'.repeat(16384), {}],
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

test('original graph admission rejects a long suffix before scanning it', async t => {
  const work = fixture({ graphCells: 24 * 514 + 15 });
  try {
    const base = await work.load(toByteSource('x\n' + 'a\n'.repeat(256)));
    const variant = await work.load(toByteSource('y\n' + 'a\n'.repeat(256)));
    const reads = t.mock.method(base.data, 'read');
    await assert.rejects(alignStoredPair(base, variant, {}, work), { code: 'LIMIT', resource: 'graphCells' });
    assert.equal(reads.mock.callCount(), 0);
    assert.equal(work.graphCells, 0);
  } finally { await work.close(); }
});

test('reverse scanning reads bounded blocks and observes cancellation before the next block', async t => {
  const controller = new AbortController(), work = fixture({}, controller.signal);
  try {
    const base = await work.load(toByteSource('x\n' + 'a\n'.repeat(16384)));
    const variant = await work.load(toByteSource('y\n' + 'a\n'.repeat(16384)));
    const read = base.data.read.bind(base.data);
    const offsets: number[] = [];
    t.mock.method(base.data, 'read', async (offset: number, size: number) => {
      assert.equal(size, 16384);
      offsets.push(offset);
      const bytes = await read(offset, size);
      if (offset > 8) controller.abort(false);
      return bytes;
    });
    await assert.rejects(alignStoredPair(base, variant, {}, work), error => error === false || (error instanceof Error && 'code' in error && error.code === 'CANCELLED'));
    assert.deepEqual(offsets, [8, 8 + base.size - 16384]);
    assert.equal(work.graphCells, 0);
  } finally { await work.close(); }
});

for (const budget of [2000, 3000, 4961, 4962]) test(`early edit preserves finite work budget ${budget}`, async () => {
  const work = fixture({ work: budget });
  try {
    const base = await work.load(toByteSource('x\n' + 'a\n'.repeat(256)));
    const variant = await work.load(toByteSource('y\n' + 'a\n'.repeat(256)));
    assert.equal(work.work, 1028);
    if (budget < 4962) {
      await assert.rejects(alignStoredPair(base, variant, {}, work), { code: 'LIMIT', resource: 'work' });
      assert.equal(work.work, budget);
      assert.equal(work.graphCells, budget === 4961 ? 4 : 0);
    } else {
      const edits = await alignStoredPair(base, variant, {}, work);
      assert.deepEqual(await edits.get(0), { base: { start: 0, end: 1 }, variant: { start: 0, end: 1 } });
      assert.equal(work.work, 4962);
      assert.equal(work.peakGraphCells, 12356);
    }
  } finally { await work.close(); }
});
