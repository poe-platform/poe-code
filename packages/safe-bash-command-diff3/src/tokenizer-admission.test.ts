import assert from 'node:assert/strict';
import { test, type TestContext } from 'node:test';
import { createDiff3Engine } from './engine.js';
import { Diff3Error, type Diff3Engine } from './contracts.js';

// Observe only the coalesced tokenizer buffer, without a production test hook.
function observeScan(t: TestContext, engine: Diff3Engine, coalescingWork: number) {
  const reads: number[] = [], unadmitted: number[] = [];
  t.mock.method(globalThis, 'Uint8Array', new Proxy(Uint8Array, {
    construct(target, args) {
      const bytes = Reflect.construct(target, args) as Uint8Array;
      return new Proxy(bytes, {
        get(buffer, key) {
          if (typeof key === 'string' && Number.isInteger(Number(key))) {
            const index = Number(key);
            reads.push(index);
            if (engine.accounting().work < coalescingWork + index + 1) unadmitted.push(index);
          }
          const value: unknown = Reflect.get(buffer, key, buffer);
          return typeof value === 'function' ? value.bind(buffer) : value;
        }
      });
    }
  }));
  return { reads, unadmitted };
}

function assertReleased(engine: Diff3Engine) {
  const accounting = engine.accounting();
  const { retainedBytes, tokens, graphCells } = accounting;
  assert.deepEqual({ retainedBytes, tokens, graphCells }, { retainedBytes: 0, tokens: 0, graphCells: 0 });
  engine.dispose(); engine.dispose();
  assert.deepEqual(engine.accounting(), accounting);
}

for (const mode of ['none', 'native', 'polled'] as const) {
  const signal = () => mode === 'none' ? undefined : mode === 'native'
    ? new AbortController().signal : { get aborted() { return false; } } as AbortSignal;

  for (const size of [64, 8192]) test(`tokenizer denies scanning before reading ${size} bytes: ${mode}`, t => {
    const coalescingWork = 2 * size + 3;
    const engine = createDiff3Engine({ work: coalescingWork }, {}, signal());
    engine.push('base', new Uint8Array(size).fill(120));
    const scan = observeScan(t, engine, coalescingWork);
    assert.throws(() => engine.end('base'), { code: 'LIMIT', resource: 'work' });
    assert.equal(engine.accounting().work, coalescingWork);
    assert.equal(scan.reads.length, 0);
    assertReleased(engine);
  });

  for (const source of ['x'.repeat(64), 'x'.repeat(63) + '\n', 'a\n\nb\nc', 'x\0tail']) {
    test(`tokenizer pre-admits exact scan work for ${JSON.stringify(source)}: ${mode}`, t => {
      const input = new TextEncoder().encode(source);
      const scanned = source.includes('\0') ? source.indexOf('\0') + 1 : input.length;
      const coalescingWork = 2 * input.length + 3;
      const engine = createDiff3Engine({ work: coalescingWork + scanned }, {}, signal());
      engine.push('base', input);
      const scan = observeScan(t, engine, coalescingWork);
      if (source.includes('\0')) assert.throws(() => engine.end('base'), { code: 'BINARY' });
      else {
        engine.end('base');
        assert.equal(engine.accounting().tokens, source === 'a\n\nb\nc' ? 4 : 1);
      }
      assert.deepEqual([...new Set(scan.reads)], Array.from({ length: scanned }, (_, index) => index));
      assert.equal(scan.unadmitted.length, 0);
      assert.equal(engine.accounting().work, coalescingWork + scanned);
      if (!source.includes('\0')) engine.dispose();
      assertReleased(engine);
    });
  }

  test(`tokenizer stops before the first byte beyond its scan allowance: ${mode}`, t => {
    const engine = createDiff3Engine({ work: 131 + 17 }, {}, signal());
    engine.push('base', new Uint8Array(64).fill(120));
    const scan = observeScan(t, engine, 131);
    assert.throws(() => engine.end('base'), { code: 'LIMIT', resource: 'work' });
    assert.deepEqual([...new Set(scan.reads)], Array.from({ length: 17 }, (_, index) => index));
    assert.equal(scan.unadmitted.length, 0);
    assertReleased(engine);
  });
}

test('polled cancellation stops tokenizer reads and releases state', t => {
  const signal = { get aborted() { return false; } } as AbortSignal;
  const engine = createDiff3Engine({}, {}, signal);
  engine.push('base', new Uint8Array(64).fill(120));
  const scan = observeScan(t, engine, 131);
  t.mock.getter(signal, 'aborted', () => (scan.reads.at(-1) ?? -1) >= 3);
  assert.throws(() => engine.end('base'), error => error instanceof Diff3Error && error.code === 'CANCELLED');
  assert.deepEqual([...new Set(scan.reads)], [0, 1, 2, 3]);
  assert.equal(scan.unadmitted.length, 0);
  assertReleased(engine);
});
