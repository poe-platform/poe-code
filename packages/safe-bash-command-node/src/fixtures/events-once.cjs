const assert = require('node:assert/strict');
const Events = require('node:events');

(async () => {
  assert.equal(Events, require('events'));
  assert.equal(Events.once, Events.EventEmitter.once);
  let cases = 0;
  // Recorded native Node 22/24 and Bun behavior: cancellation removes both
  // temporary emitter listeners immediately; the first event/error wins.
  for (const key of ['ready', Symbol('ready'), 'error']) {
    for (const reason of [undefined, null, 'stop', { stop: true }]) {
      for (const existing of [false, true]) {
        for (const mode of ['plain', 'pre-aborted', 'aborted', 'event-first', 'error-first']) {
          const emitter = new Events(), controller = new AbortController();
          const signal = controller.signal, abortListeners = new Set();
          const add = signal.addEventListener, remove = signal.removeEventListener;
          signal.addEventListener = function (type, listener, options) {
            if (type === 'abort') abortListeners.add(listener);
            return add.call(this, type, listener, options);
          };
          signal.removeEventListener = function (type, listener, options) {
            if (type === 'abort') abortListeners.delete(listener);
            return remove.call(this, type, listener, options);
          };
          const retained = () => {};
          if (existing) {
            emitter.on(key, retained);
            if (key !== 'error') emitter.on('error', retained);
            signal.addEventListener('abort', retained);
          }
          const baseline = Number(existing);
          if (mode === 'pre-aborted') controller.abort(reason);
          const promise = Events.once(emitter, key, mode === 'plain' ? undefined : { signal })
            .then(values => ({ values }), error => ({ error }));
          const waiting = mode !== 'pre-aborted';
          assert.equal(emitter.listenerCount(key), baseline + Number(waiting));
          assert.equal(emitter.listenerCount('error'), baseline + Number(waiting));
          assert.equal(abortListeners.size, baseline + Number(waiting && mode !== 'plain'));
          const failure = new Error('emitted error');
          if (mode === 'aborted') controller.abort(reason);
          if (mode === 'pre-aborted' || mode === 'aborted') {
            assert.equal(emitter.listenerCount(key), baseline);
            assert.equal(emitter.listenerCount('error'), baseline);
            assert.equal(abortListeners.size, baseline);
            if (key !== 'error' || existing) emitter.emit(key, 12, 34);
          } else {
            if (mode === 'error-first') emitter.emit('error', failure);
            else emitter.emit(key, 12, 34);
            assert.equal(abortListeners.size, baseline);
            controller.abort(reason);
          }
          const outcome = await promise;
          if (mode === 'pre-aborted' || mode === 'aborted') {
            assert.equal(outcome.error.name, 'AbortError');
            assert.equal(outcome.error.code, 'ABORT_ERR');
            assert.equal(outcome.error.cause, signal.reason);
          } else if (mode === 'error-first') {
            if (key === 'error') assert.deepEqual(outcome.values, [failure]);
            else assert.equal(outcome.error, failure);
          } else assert.deepEqual(outcome.values, [12, 34]);
          assert.deepEqual(emitter.listeners(key), existing ? [retained] : []);
          assert.deepEqual(emitter.listeners('error'), existing ? [retained] : []);
          assert.deepEqual([...abortListeners], existing ? [retained] : []);
          cases++;
        }
      }
    }
  }
  console.log(cases + ' cases passed');
  for (const emitter of [process, new (require('node:stream').PassThrough)()]) {
    const controller = new AbortController();
    const promise = Events.once(emitter, 'ready', { signal: controller.signal })
      .then(() => assert.fail('cancelled wait resolved'), error => error);
    controller.abort('integration');
    assert.equal((await promise).cause, 'integration');
    assert.equal(emitter.listenerCount('ready'), 0);
  }
  const target = new AbortController(), cancellation = new AbortController();
  const cancelled = Events.once(target.signal, 'abort', { signal: cancellation.signal })
    .then(() => assert.fail('cancelled target wait resolved'), error => error);
  cancellation.abort('target');
  target.abort();
  assert.equal((await cancelled).cause, 'target');
  const next = new AbortController();
  const event = Events.once(next.signal, 'abort');
  next.abort();
  assert.equal((await event)[0].target, next.signal);
  const emitter = new Events(), controller = new AbortController();
  const other = Events.once(emitter, 'ready');
  const cancelledWait = Events.once(emitter, 'ready', { signal: controller.signal }).catch(error => error);
  controller.abort('one wait');
  assert.equal((await cancelledWait).cause, 'one wait');
  assert.equal(emitter.listenerCount('ready'), 1);
  assert.equal(emitter.listenerCount('error'), 1);
  emitter.emit('ready', 42);
  assert.deepEqual(await other, [42]);
  const reentrant = new Events(), guard = new AbortController();
  reentrant.on('newListener', () => guard.abort('during registration'));
  const interrupted = Events.once(reentrant, 'ready', { signal: guard.signal }).catch(error => error);
  assert.equal((await interrupted).cause, 'during registration');
  assert.equal(reentrant.listenerCount('ready'), 0);
  assert.equal(reentrant.listenerCount('error'), 0);
  console.log('integration passed');
})().catch(error => { console.error(error); process.exitCode = 1; });
