import assert from 'node:assert/strict';
import test from 'node:test';
import { createFmtEngine } from './engine.js';
import { parseFmtArguments } from './arguments.js';

test('short-word emission avoids temporary views and preserves byte accounting', t => {
  const encode = (text: string): Uint8Array => new TextEncoder().encode(text);
  const input = encode('é cat 🙂 dog\n'.repeat(100));
  const engine = createFmtEngine(parseFmtArguments([encode('-w60'), encode('-s')]), {}, new AbortController().signal);
  const machine = engine.run();
  const outputs: Uint8Array[] = [];
  const subarray = t.mock.method(Uint8Array.prototype, 'subarray');
  assert.equal(machine.next().value, 'input');
  let step = machine.next(input);
  while (!step.done) {
    if (step.value instanceof Uint8Array) outputs.push(step.value);
    step = machine.next(step.value === 'input' ? null : undefined);
  }
  assert.equal(subarray.mock.callCount(), 0);
  assert.deepEqual(Buffer.concat(outputs), Buffer.from(input));
  assert.equal(engine.accounting().inputBytes, input.length);
  assert.equal(engine.accounting().outputBytes, input.length);
  assert.equal(engine.accounting().retainedBytes, 0);
});
