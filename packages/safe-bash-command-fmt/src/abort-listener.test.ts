import assert from 'node:assert/strict';
import { getEventListeners } from 'node:events';
import test from 'node:test';
import { parseFmtArguments } from './arguments.js';
import { createFmtEngine } from './engine.js';

for (const finish of ['completion', 'work limit', 'return', 'dispose', 'dispose while running']) {
  test(`engine detaches its abort listener after ${finish}`, () => {
    const controller = new AbortController();
    let unrelatedAborts = 0;
    const unrelated = (): void => { unrelatedAborts++; };
    controller.signal.addEventListener('abort', unrelated);
    const baseline = getEventListeners(controller.signal, 'abort');

    for (let invocation = 0; invocation < 3; invocation++) {
      const engine = createFmtEngine(parseFmtArguments([]), finish === 'work limit' ? { work: 0 } : {}, controller.signal);
      assert.equal(getEventListeners(controller.signal, 'abort').length, baseline.length + 1);
      const machine = engine.run();
      if (finish === 'work limit') {
        assert.throws(() => machine.next(), { code: 'LIMIT' });
      } else if (finish === 'dispose') {
        engine.dispose();
      } else {
        assert.equal(machine.next().value, 'input');
        if (finish === 'completion') {
          let step = machine.next(null);
          while (!step.done) step = machine.next();
        } else if (finish === 'return') {
          assert.equal(machine.return().done, true);
        } else {
          engine.dispose();
          assert.throws(() => machine.next(), { code: 'CLOSED' });
        }
      }
      assert.equal(engine.accounting().retainedBytes, 0);
      assert.deepEqual(getEventListeners(controller.signal, 'abort'), baseline);
      engine.dispose();
      engine.dispose();
      assert.deepEqual(getEventListeners(controller.signal, 'abort'), baseline);
    }
    controller.abort();
    assert.equal(unrelatedAborts, 1);
  });
}

test('a live engine still observes abort and releases retained input', () => {
  const controller = new AbortController();
  const engine = createFmtEngine(parseFmtArguments([]), {}, controller.signal);
  const machine = engine.run();
  assert.equal(machine.next().value, 'input');
  assert.equal(machine.next(new TextEncoder().encode('one two')).value, 'input');
  assert.ok(engine.accounting().retainedBytes > 0);
  controller.abort();
  assert.throws(() => machine.next(null), { code: 'CANCELLED' });
  assert.equal(engine.accounting().retainedBytes, 0);
  assert.deepEqual(getEventListeners(controller.signal, 'abort'), []);
});
