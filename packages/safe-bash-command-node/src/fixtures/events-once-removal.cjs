const assert = require('node:assert/strict');
const Events = require('node:events');

(async () => {
  for (const key of ['ready', Symbol('ready'), 'error']) {
    for (const count of [16, 128, 512]) for (const fail of [false, true]) {
      const emitter = new Events();
      emitter.setMaxListeners(0);
      const retained = () => {};
      emitter.on(key, retained);
      if (key !== 'error') emitter.on('error', retained);
      let eventRemovals = 0, errorRemovals = 0, missing = 0;
      const remove = emitter.removeListener;
      emitter.removeListener = function (event, listener) {
        const before = this.listenerCount(event);
        const result = remove.call(this, event, listener);
        if (event === key) eventRemovals++;
        else if (event === 'error') errorRemovals++;
        if (this.listenerCount(event) === before) missing++;
        return result;
      };
      const controller = new AbortController();
      const failure = new Error('emitted error');
      const waits = Array.from({ length: count }, (_, index) => Events.once(emitter, key,
        index === 0 ? { signal: controller.signal } : undefined).catch(error => error));
      emitter.emit(fail ? 'error' : key, fail ? failure : 3);
      assert.equal(eventRemovals, count);
      assert.equal(errorRemovals, key === 'error' ? 0 : count);
      assert.equal(missing, 0);
      assert.deepEqual(emitter.listeners(key), [retained]);
      assert.deepEqual(emitter.listeners('error'), [retained]);
      controller.abort('already settled');
      assert.equal(missing, 0);
      for (const value of await Promise.all(waits)) {
        if (fail && key !== 'error') assert.equal(value, failure);
        else assert.deepEqual(value, [fail ? failure : 3]);
      }
    }
  }
  console.log('removal counts passed');
  for (const emitter of [new Events(), process, new (require('node:stream').PassThrough)()]) {
    const key = Symbol('ready'), calls = [], controller = new AbortController();
    const first = Events.once(emitter, key, { signal: controller.signal });
    const second = Events.once(emitter, key);
    const reenter = () => { calls.push('reenter'); emitter.emit(key, 2); };
    const retained = value => calls.push(value);
    emitter.prependOnceListener(key, reenter);
    emitter.on(key, retained);
    assert.equal(emitter.listeners(key)[0], reenter);
    assert.equal(emitter.listeners(key)[3], retained);
    emitter.emit(key, 1);
    controller.abort('already resolved');
    assert.deepEqual(await Promise.all([first, second]), [[2], [2]]);
    assert.deepEqual(calls, ['reenter', 2, 1]);
    assert.deepEqual(emitter.listeners(key), [retained]);
    emitter.removeListener(key, retained);
  }
  console.log('reentrant emission passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
