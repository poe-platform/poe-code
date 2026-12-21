import assert from 'node:assert/strict';
import { test } from 'node:test';
import { VirtualChild } from './virtual-child.js';

test('preparation failure cleans acquired resources and never runs', async () => {
  const child = new VirtualChild();
  const error = new Error('launch');
  let cleaned = 0;
  await assert.rejects(child.prepare(context => {
    context.registerCleanup(() => { cleaned++; });
    throw error;
  }), error);
  assert.deepEqual(await child.completion, {kind:'failure', reason:error});
  assert.equal(cleaned, 1);
});

test('cancellation drains cleanup once and preserves the requested termination status', async () => {
  const child = new VirtualChild();
  let release!: () => void;
  const held = new Promise<void>(resolve => { release = resolve; });
  let cleaned = 0;
  await child.prepare(context => {
    context.registerCleanup(() => { cleaned++; release(); });
    return {async run() { await held; context.signal.throwIfAborted(); return 0; }};
  });
  child.start();
  child.cancel(new Error('killed'), -9);
  await child.clean();
  assert.deepEqual(await child.completion, {kind:'status', status:-9});
  await child.clean();
  assert.equal(cleaned, 1);
});

test('owner cancellation overrides child termination and cleanup errors remain observable', async () => {
  const owner = new AbortController();
  const child = new VirtualChild({signal:owner.signal});
  const failure = new Error('cleanup');
  await child.prepare(context => {
    context.registerCleanup(() => { throw failure; });
    return {run:() => 3};
  });
  const reason = new Error('owner');
  owner.abort(reason);
  child.cancel(new Error('kill'), -9);
  child.start();
  assert.deepEqual(await child.completion, {kind:'failure', reason});
  assert.deepEqual(child.cleanupFailures, [failure]);
});
