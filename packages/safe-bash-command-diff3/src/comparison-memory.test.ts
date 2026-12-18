import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs';
import type { CommandContext } from 'safe-bash-contracts';
import { diff3DefaultLimits } from './behavior.js';
import { equalStoredLines, storedLine, StoredWork } from './stored.js';

function fixture() {
  let live = 0, limit = Infinity;
  const controller = new AbortController();
  const context: CommandContext = {
    command: 'diff3', args: [], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    signal: controller.signal, stdin: toByteSource(''),
    stdout: { async write() {} }, stderr: { async write() {} },
    memoryBudget: { reserve(bytes) {
      if (live + bytes > limit) throw new Error('Shared memory limit');
      live += bytes;
      let released = false;
      return () => { assert.equal(released, false); released = true; live -= bytes; };
    } }
  };
  return { work: new StoredWork(context, diff3DefaultLimits), controller,
    live: () => live, allow: (bytes: number) => { limit = live + bytes; } };
}

test('one payload allowance rejects before reading an unadmitted comparison pair', async t => {
  const f = fixture();
  try {
    const left = await storedLine(await f.work.load(toByteSource('x'.repeat(64))), 0);
    const right = await storedLine(await f.work.load(toByteSource('x'.repeat(64))), 0);
    const baseline = f.live();
    f.allow(64);
    const a = t.mock.method(left.document.data, 'read'), b = t.mock.method(right.document.data, 'read');
    await assert.rejects(equalStoredLines(left, right, {}, f.work), /Shared memory limit/);
    assert.equal(a.mock.callCount(), 0);
    assert.equal(b.mock.callCount(), 0);
    assert.equal(f.live(), baseline);
  } finally { await f.work.close(); }
  assert.equal(f.live(), 0);
});

for (const outcome of ['equal', 'mismatch', 'left failure', 'right failure', 'cancel read', 'cancel checkpoint', 'boundary'] as const) {
  test(`comparison buffers remain reserved until retirement: ${outcome}`, async t => {
    const f = fixture(), size = outcome === 'boundary' ? 16385 : 64;
    const reason = new Error(outcome);
    try {
      const left = await storedLine(await f.work.load(toByteSource('x'.repeat(size))), 0);
      const right = await storedLine(await f.work.load(toByteSource(outcome === 'mismatch' ? 'y' + 'x'.repeat(size - 1) : 'x'.repeat(size))), 0);
      const baseline = f.live(), reads: number[] = [];
      // Two owned blocks plus transient storage read/page IO admission.
      f.allow(4 * Math.min(16384, size));
      for (const [side, line] of [['left', left], ['right', right]] as const) {
        const read = line.document.data.read.bind(line.document.data);
        t.mock.method(line.document.data, 'read', async (position: number, length: number) => {
          assert.equal(f.live(), baseline + 2 * length, 'admit both payloads before reading');
          if (outcome === `${side} failure`) throw reason;
          const bytes = await read(position, length);
          assert.equal(f.live(), baseline + 2 * length, 'keep returned payloads admitted');
          reads.push(length);
          if (outcome === 'cancel read' && side === 'right') f.controller.abort(reason);
          return bytes;
        });
      }
      const checkpoint = f.work.checkpoint.bind(f.work);
      t.mock.method(f.work, 'checkpoint', () => {
        assert.ok(f.live() >= baseline + 2, 'comparison remains admitted through checkpoint');
        if (outcome === 'cancel checkpoint') f.controller.abort(reason);
        return checkpoint();
      });
      const comparison = equalStoredLines(left, right, {}, f.work);
      if (outcome.includes('failure') || outcome.startsWith('cancel')) {
        await assert.rejects(comparison, error => error === reason);
      } else {
        assert.equal(await comparison, outcome !== 'mismatch');
        assert.deepEqual(reads, outcome === 'boundary' ? [16384, 16384, 1, 1] : [64, 64]);
      }
      assert.equal(f.live(), baseline);
    } finally { await f.work.close(); }
    assert.equal(f.live(), 0);
  });
}
