import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs';
import { toByteSource } from 'safe-bash-contracts';
import { parseCustom } from './custom.js';
import { Budget, settings, type HexdumpLimits } from './internal.js';
import { run } from './test-helpers.js';

function budgetFor(limits: Partial<HexdumpLimits>, args: string[] = []): Budget {
  const signal = new AbortController().signal;
  return new Budget({
    command: 'hexdump', args, cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    stdin: toByteSource(''), stdout: { async write() {} }, stderr: { async write() {} }, signal,
  }, settings({ limits }), signal, signal, { closed: false });
}

// Observe actual node insertion and budget admission without a production hook.
function observe(budget: Budget, action: () => void): string[] {
  const events: string[] = [];
  const push = Array.prototype.push;
  const retain = budget.retain;
  budget.retain = function (amount) {
    events[events.length] = `retain ${amount}`;
    retain.call(this, amount);
  };
  Array.prototype.push = function (...items: unknown[]) {
    for (const item of items) {
      if (item && typeof item === 'object') {
        if ('parts' in item) events[events.length] = 'unit';
        else if ('code' in item) events[events.length] = 'conversion';
      }
    }
    return Reflect.apply(push, this, items);
  };
  try { action(); } finally { Array.prototype.push = push; budget.retain = retain; }
  return events;
}

test('sixteen empty units stop at the first unadmitted unit and release the partial tree', () => {
  const text = '"" '.repeat(16);
  const budget = budgetFor({ maxBufferedBytes: 1000 }, ['-e', text]);
  budget.arguments(); // Existing arguments own 656 bytes.
  const events = observe(budget, () => {
    assert.throws(() => parseCustom(text, budget), /buffered bytes limit/);
  });
  assert.deepEqual(events, [
    'retain 96', 'retain 64', 'unit', 'retain 64', 'unit', 'retain 64', 'unit',
    'retain 64', 'retain -288',
  ]);
  assert.doesNotThrow(() => budget.retain(344));
});

test('a smaller tree fits the exact text and unit reservation', () => {
  const text = '"" '.repeat(3);
  const budget = budgetFor({ maxBufferedBytes: text.length * 2 + 3 * 64 });
  const events = observe(budget, () => assert.equal(parseCustom(text, budget).units.length, 3));
  assert.deepEqual(events, ['retain 18', 'retain 64', 'unit', 'retain 64', 'unit', 'retain 64', 'unit']);
  assert.equal(budget.canRetain(1), false);
});

test('conversion-dense formats reserve each part before inserting it', () => {
  const text = '"' + '%c'.repeat(16) + '"';
  const budget = budgetFor({ maxBufferedBytes: text.length * 2 + 64 + 2 * 96 });
  const events = observe(budget, () => assert.throws(() => parseCustom(text, budget), /buffered bytes limit/));
  assert.deepEqual(events, [
    'retain 68', 'retain 64', 'retain 96', 'conversion', 'retain 96', 'conversion',
    'retain 96', 'retain -324',
  ]);
  assert.doesNotThrow(() => budget.retain(324));
  const exact = budgetFor({ maxBufferedBytes: text.length * 2 + 64 + 16 * 96 });
  const format = parseCustom(text, exact);
  assert.equal(format.size, 16);
  assert.equal(format.units[0]!.parts.length, 16);
  assert.equal(exact.canRetain(1), false);
});

test('trailing literal slots are admitted separately from their text', () => {
  const budget = budgetFor({ maxBufferedBytes: 77 });
  assert.throws(() => parseCustom('"a"', budget), /buffered bytes limit/);
  assert.doesNotThrow(() => budget.retain(77));
  const exact = budgetFor({ maxBufferedBytes: 78 });
  assert.deepEqual(parseCustom('"a"', exact).units[0]!.parts, ['a']);
  assert.equal(exact.canRetain(1), false);
});

for (const text of ['"%c" "unterminated', '"%c" 1/1 "%c%c"', '"%c" 1000/1 "%c"']) {
  test(`parse failure releases admitted nodes: ${text}`, () => {
    const budget = budgetFor({ maxBufferedBytes: 800 });
    budget.retain(100);
    assert.throws(() => parseCustom(text, budget));
    assert.doesNotThrow(() => budget.retain(700));
  });
}

test('work limits cover empty units and whitespace', () => {
  for (const text of ['"" '.repeat(16), ' '.repeat(48)]) {
    const budget = budgetFor({ maxWork: text.length - 1, maxBufferedBytes: 2000 });
    assert.throws(() => parseCustom(text, budget), /work limit/);
    assert.doesNotThrow(() => budget.retain(2000));
  }
});

test('format rejection precedes input acquisition and output writes', async () => {
  let pulls = 0, writes = 0;
  const result = await run(['-e', '"" '.repeat(16)], Uint8Array.of(65), {
    limits: { maxBufferedBytes: 1000 },
  }, {
    stdin: { [Symbol.asyncIterator]() { pulls++; throw new Error('input acquired'); } },
    stdout: { get write() { writes++; return async () => {}; } },
  });
  assert.equal(result.exitCode, 1);
  assert.equal(Buffer.from(result.stderr, 'hex').toString(), 'hexdump: buffered bytes limit exceeded\n');
  assert.equal(pulls, 0);
  assert.equal(writes, 0);
  assert.equal(result.stdout, '');
});
