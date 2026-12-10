import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { test } from 'node:test';
import { setImmediate as nextTurn } from 'node:timers/promises';
import { createPlaywrightCli, createPlaywrightController } from '../../src/commands/playwright/index.js';
import type { PlaywrightAdapter, PlaywrightContext, PlaywrightElementHandle, PlaywrightLease, PlaywrightPage } from '../../src/playwright/index.js';
import { parsePlaywrightOperationOutcome, validatePlaywrightSessionName } from '../../src/playwright/index.js';
import { Shell } from '../../src/shell/index.js';
import { createMemoryFuseFileSystem } from '../../src/fs/memory/index.js';
import { createSnapshotFrame } from '../helpers/playwright-snapshot.js';

test('public recovery validators retain only bounded correlation metadata', () => {
  const stored = { operationId: 'receipt_123-A', status: 'unknown' as const,
    url: 'https://example.test/private', script: 'private script', credentials: 'private credential' };
  const receipt = parsePlaywrightOperationOutcome(stored);
  assert.deepEqual(receipt, { operationId: stored.operationId, status: 'unknown' });
  assert.notEqual(receipt, stored);
  assert.ok(Object.isFrozen(receipt));
  for (const status of ['running', 'completed', 'unknown'] as const) {
    assert.equal(parsePlaywrightOperationOutcome({ operationId: 'a'.repeat(128), status }).status, status);
  }
  for (const name of ['', 'https://example.test', 'script()', 'user:password', null]) {
    assert.throws(() => validatePlaywrightSessionName(name));
    assert.throws(() => parsePlaywrightOperationOutcome({ operationId: name as string, status: 'running' }));
  }
  validatePlaywrightSessionName('a'.repeat(129));
  assert.equal(parsePlaywrightOperationOutcome({ operationId: 'a'.repeat(129), status: 'running' }).operationId.length, 129);
  assert.throws(() => validatePlaywrightSessionName('a'.repeat(129), 128));
  assert.throws(() => parsePlaywrightOperationOutcome({ operationId: 'receipt', status: 'invalid' as 'running' }));
});

function deferred<Value = void>() {
  let resolve!: (value: Value) => void;
  const promise = new Promise<Value>(complete => { resolve = complete; });
  return { promise, resolve };
}

function browser() {
  const contextEvents = new EventEmitter();
  const pageEvents = new EventEmitter();
  const closedListeners = new Set<() => void>();
  const closedHistory: (() => void)[] = [];
  const calls = { releases: 0, acquisitions: 0, newPages: 0, contextCloses: 0, clicks: 0 };
  const node = { isConnected: true, tagName: 'BUTTON', textContent: 'Save', getAttribute: () => null };
  const native: PlaywrightElementHandle = {
    async click() { calls.clicks++; }, async fill() {}, async dispose() {},
    async evaluate(callback, argument) { return callback(node, argument!); },
  };
  const snapshot = createSnapshotFrame([{ node, native }]);
  const pages: PlaywrightPage[] = [];
  const page = Object.assign(pageEvents, {
    async goto() {}, url: () => 'https://example.test/retained',
    frames: () => [snapshot.frame],
    locator: () => ({ async click() {}, async fill() {}, async ariaSnapshot() { return ''; } }),
    keyboard: { async press() {} }, async screenshot() { return new Uint8Array(); },
    async close() { pages.splice(pages.indexOf(page), 1); pageEvents.emit('close'); },
  }) satisfies PlaywrightPage;
  pages.push(page);
  const context = Object.assign(contextEvents, {
    async newPage(): Promise<PlaywrightPage> { calls.newPages++; throw new Error('restore must not create a page'); },
    pages: () => [...pages], async close() { calls.contextCloses++; },
  }) satisfies PlaywrightContext;
  const lease: PlaywrightLease = {
    context,
    onClosed(listener) {
      closedListeners.add(listener);
      closedHistory.push(listener);
      return () => { closedListeners.delete(listener); };
    },
    async release() { calls.releases++; },
  };
  const adapter: PlaywrightAdapter = {
    browsers: { chromium: { headed: false } },
    async acquire() { calls.acquisitions++; throw new Error('restore must not acquire a new browser'); },
  };
  return { adapter, lease, context, page, pages, pageEvents, contextEvents, closedListeners, closedHistory, calls, snapshot };
}

async function run(controller: ReturnType<typeof createPlaywrightController>, args: string[]) {
  let output = '';
  await controller.run({ args, env: {}, signal: new AbortController().signal, write: async text => { output += text; } });
  return output;
}

test('recovery inspection never restores and returns only safe correlated metadata', async () => {
  const host = browser();
  let inspections = 0;
  const controller = createPlaywrightController({ adapter: host.adapter, persistence: {
    async inspectRecovery() { inspections++; return { hasStorage: true, operation: { operationId: 'post-112', status: 'running' }, url: 'https://secret.test/token' }; },
    async restore() { assert.fail('inspection must not restore'); }, async checkpoint() {}, async delete() {},
  } });
  try {
    assert.deepEqual(await controller.inspectRecovery({ name: 'owned' }), {
      name: 'owned', status: 'saved-storage', livePageStateLost: true, operation: { operationId: 'post-112', status: 'unknown' },
    });
    await controller.restoreSession({ name: 'owned', async acquire() { return { lease: host.lease, selectedPage: host.page }; } });
    assert.equal((await controller.inspectRecovery({ name: 'owned' })).status, 'live-page');
    assert.equal(inspections, 2);
    assert.equal(host.calls.newPages, 0);
  } finally { await controller.dispose(); }
});

test('correlation is reserved before effects and an interrupted effect stays unknown', async () => {
  const host = browser();
  const records: string[] = [];
  const failure = new Error('credentials-must-not-appear');
  const abort = new AbortController();
  host.page.keyboard.press = async () => { records.push('effect'); abort.abort(failure); throw failure; };
  const controller = createPlaywrightController({ adapter: host.adapter, persistence: {
    async recordOperation({ operation }) { records.push(operation.status); },
    async restore() { return undefined; }, async checkpoint() {}, async delete() {},
  } });
  try {
    await controller.restoreSession({ name: 'owned', async acquire() { return { lease: host.lease, selectedPage: host.page }; } });
    await assert.rejects(controller.run({ args: ['-s=owned', 'press', 'Enter'], operationId: 'post-112',
      env: {}, signal: abort.signal, async write() {} }), error => error === failure);
    assert.deepEqual(records, ['running', 'effect', 'unknown']);
    assert.deepEqual(await controller.inspectRecovery({ name: 'owned' }), {
      name: 'owned', status: 'unavailable', livePageStateLost: true, operation: { operationId: 'post-112', status: 'unknown' },
    });
  } finally { await controller.dispose(); }
});

test('storage recovery bypasses initPage modules and keeps live page loss explicit', async () => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter });
  try {
    await controller.restoreSession({ name: 'owned', recovery: 'saved-storage',
      configuration: { initPages: [{ filename: 'side-effect.js', source: 'sideEffect()' }] },
      async acquire() { return { lease: host.lease, selectedPage: host.page, async initialize() { assert.fail('must not replay'); } }; },
    });
    assert.deepEqual(await controller.inspectRecovery({ name: 'owned' }), {
      name: 'owned', status: 'saved-storage', livePageStateLost: true,
    });
  } finally { await controller.dispose(); }
});

test('failed durable operation reservation prevents restoration and browser effects', async () => {
  const failure = new Error('reservation unavailable');
  const controller = createPlaywrightController({ adapter: browser().adapter, persistence: {
    async recordOperation() { throw failure; },
    async restore() { assert.fail('reservation must precede restoration'); },
    async checkpoint() {}, async delete() {},
  } });
  try {
    await assert.rejects(controller.run({ args: ['-s=owned', 'press', 'Enter'], operationId: 'post-112',
      env: {}, signal: new AbortController().signal, async write() {} }), error => error === failure);
  } finally { await controller.dispose(); }
});

test('successful effect records completed with an automatically generated opaque identity', async () => {
  const host = browser();
  const records: ReturnType<typeof parsePlaywrightOperationOutcome>[] = [];
  const controller = createPlaywrightController({ adapter: host.adapter, persistence: {
    async recordOperation({ operation }) { records.push(operation); },
    async restore() { return undefined; }, async checkpoint() {}, async delete() {},
  } });
  try {
    await controller.restoreSession({ name: 'owned', async acquire() { return { lease: host.lease, selectedPage: host.page }; } });
    await run(controller, ['-s=owned', 'press', 'Enter']);
    assert.deepEqual(records.map(record => record.status), ['running', 'completed']);
    assert.equal(records[0]!.operationId, records[1]!.operationId);
    assert.ok(records[0]!.operationId.length > 0);
    const recovered = await controller.inspectRecovery({ name: 'owned' });
    assert.equal(recovered.status, 'live-page');
    assert.equal(recovered.operation!.status, 'completed');
  } finally { await controller.dispose(); }
});

test('delete-data retires durable receipts even when output fails after deletion', async () => {
  for (const outputFails of [false, true]) {
    const receipts = new Map<string, { operationId: string; status: string }>();
    const calls: string[] = [];
    const failure = new Error('output unavailable');
    const controller = createPlaywrightController({ adapter: browser().adapter, persistence: {
      async recordOperation({ name, operation }) { calls.push(operation.status); receipts.set(name, operation); },
      async restore() { return undefined; }, async checkpoint() {},
      async delete(name) { calls.push('delete'); receipts.delete(name); },
    } });
    try {
      const deletion = controller.run({ args: ['-s=owned', 'delete-data'], operationId: 'delete-123',
        env: {}, signal: new AbortController().signal, async write() { if (outputFails) throw failure; } });
      if (outputFails) await assert.rejects(deletion, error => error === failure);
      else await deletion;
      assert.deepEqual(calls, ['running', 'delete']);
      assert.equal(receipts.has('owned'), false);
      assert.equal((await controller.inspectRecovery({ name: 'owned' })).operation, undefined);
    } finally { await controller.dispose(); }
  }
});

test('durable terminal updates cannot replace a newer admission from another controller', async () => {
  const old = browser();
  const next = browser();
  const terminalEntered = deferred();
  const terminalRelease = deferred();
  const effectEntered = deferred();
  const effectRelease = deferred();
  const receipts = new Map<string, { operationId: string; status: string }>();
  const persistence = {
    async recordOperation({ name, operation }: { name: string; operation: { operationId: string; status: string } }) {
      if (operation.operationId === 'old' && operation.status !== 'running') {
        terminalEntered.resolve();
        await terminalRelease.promise;
      }
      if (operation.status === 'running' || receipts.get(name)?.operationId === operation.operationId) receipts.set(name, operation);
    },
    async restore() { return undefined; }, async checkpoint() {}, async delete(name: string) { receipts.delete(name); },
  };
  next.page.keyboard.press = async () => { effectEntered.resolve(); await effectRelease.promise; };
  const first = createPlaywrightController({ adapter: old.adapter, persistence });
  const second = createPlaywrightController({ adapter: next.adapter, persistence });
  await first.restoreSession({ name: 'owned', async acquire() { return { lease: old.lease, selectedPage: old.page }; } });
  await second.restoreSession({ name: 'owned', async acquire() { return { lease: next.lease, selectedPage: next.page }; } });
  const earlier = first.run({ args: ['-s=owned', 'press', 'Enter'], operationId: 'old', env: {}, signal: new AbortController().signal, async write() {} });
  await terminalEntered.promise;
  const later = second.run({ args: ['-s=owned', 'press', 'Enter'], operationId: 'new', env: {}, signal: new AbortController().signal, async write() {} });
  try {
    await effectEntered.promise;
    terminalRelease.resolve();
    await earlier;
    assert.deepEqual(receipts.get('owned'), { operationId: 'new', status: 'running' });
    effectRelease.resolve();
    await later;
    assert.deepEqual(receipts.get('owned'), { operationId: 'new', status: 'completed' });
  } finally {
    terminalRelease.resolve(); effectRelease.resolve();
    await Promise.allSettled([earlier, later]);
    await Promise.all([first.dispose(), second.dispose()]);
  }
});

test('failed delete-data retains an unknown durable receipt', async () => {
  const records: string[] = [];
  const failure = new Error('deletion unavailable');
  const controller = createPlaywrightController({ adapter: browser().adapter, persistence: {
    async recordOperation({ operation }) { records.push(operation.status); },
    async restore() { return undefined; }, async checkpoint() {}, async delete() { throw failure; },
  } });
  try {
    await assert.rejects(run(controller, ['-s=owned', 'delete-data']), error => error === failure);
    assert.deepEqual(records, ['running', 'unknown']);
  } finally { await controller.dispose(); }
});

test('lazy restoration observes the first initialized navigation before exposing its session', async () => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter, persistence: {
    async restore() { return { lease: host.lease, selectedPage: host.page, async initialize({ signal }: { signal: AbortSignal }) {
      signal.throwIfAborted();
      assert.deepEqual(controller.inspectSessions(), []);
      host.contextEvents.emit('console', { page: () => host.page, type: () => 'log', text: () => 'first navigation', location: () => ({ url: host.page.url(), lineNumber: 1, columnNumber: 0 }) });
    } }; },
    async checkpoint() {}, async delete() {},
  } });
  try { assert.match(await run(controller, ['-s=owned', 'console']), /first navigation/); }
  finally { await controller.dispose(); }
});

for (const cancelled of [false, true]) test(`restore initializer ${cancelled ? 'cancellation' : 'failure'} retires its owned lease`, async () => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter });
  const abort = new AbortController();
  const failure = new Error('initialization failed');
  await assert.rejects(controller.restoreSession({ name: 'owned', signal: abort.signal, async acquire() {
    return { lease: host.lease, selectedPage: host.page, async initialize({ signal }: { signal: AbortSignal }) {
      if (cancelled) { abort.abort(failure); signal.throwIfAborted(); }
      throw failure;
    } };
  } }), error => error === failure);
  assert.equal(host.calls.releases, 1);
  assert.deepEqual(controller.inspectSessions(), []);
  assert.deepEqual(host.contextEvents.eventNames(), []);
  assert.equal(host.closedListeners.size, 0);
  await controller.dispose();
});

test('cancelling an in-flight initializer starts lease retirement before waiting for initialization', async () => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter });
  const abort = new AbortController();
  const entered = deferred();
  const finish = deferred();
  const restoring = Promise.allSettled([controller.restoreSession({ name: 'owned', signal: abort.signal, async acquire() {
    return { lease: host.lease, selectedPage: host.page, async initialize() { entered.resolve(); await finish.promise; } };
  } })]);
  await entered.promise;
  abort.abort(new Error('cancelled initializer'));
  await nextTurn();
  try { assert.equal(host.calls.releases, 1); }
  finally { finish.resolve(); await restoring; await controller.dispose(); }
  assert.equal((await restoring)[0]!.status, 'rejected');
});

test('dispose drains late restore acquisition and lease cleanup without exposing a checkpoint', async () => {
  const host = browser();
  const entered = deferred();
  const deliver = deferred();
  const cleanupEntered = deferred();
  const cleanupRelease = deferred();
  const controller = createPlaywrightController({ adapter: host.adapter });
  let acquisitionSignal: AbortSignal | undefined;
  const restore = controller.restoreSession({ name: 'owned', async acquire({ signal }) {
    acquisitionSignal = signal;
    entered.resolve();
    await deliver.promise;
    return { lease: { ...host.lease, async release() {
      cleanupEntered.resolve();
      await cleanupRelease.promise;
      await host.lease.release();
    } }, selectedPage: host.page };
  } });
  const restored = Promise.allSettled([restore]);
  await entered.promise;
  const disposal = controller.dispose();
  let disposed = false;
  void disposal.then(() => { disposed = true; }, () => { disposed = true; });
  try {
    assert.equal(controller.dispose(), disposal);
    assert.equal(acquisitionSignal!.aborted, true);
    assert.deepEqual(controller.inspectSessions(), []);
    deliver.resolve();
    await cleanupEntered.promise;
    await nextTurn();
    assert.equal(disposed, false, 'dispose must wait for the late lease to retire');
    await assert.rejects(controller.restoreSession({ name: 'later', async acquire() {
      assert.fail('disposed controller must not acquire');
    } }), /disposed/);
  } finally { deliver.resolve(); cleanupRelease.resolve(); await Promise.all([restored, disposal]); }
  assert.deepEqual(await restored, [{ status: 'rejected', reason: acquisitionSignal!.reason }]);
  assert.deepEqual(host.calls, { releases: 1, acquisitions: 0, newPages: 0, contextCloses: 0, clicks: 0 });
});

test('restore cancellation keeps the falsey reason when the acquisition rejects late', async () => {
  const controller = createPlaywrightController();
  const abort = new AbortController();
  const entered = deferred();
  const release = deferred();
  const restored = Promise.allSettled([controller.restoreSession({ name: 'owned', signal: abort.signal,
    async acquire() { entered.resolve(); await release.promise; throw new Error('late reconnect failure'); },
  })]);
  try {
    await entered.promise;
    abort.abort(false);
    release.resolve();
    assert.deepEqual(await restored, [{ status: 'rejected', reason: false }]);
    assert.deepEqual(controller.inspectSessions(), []);
  } finally { release.resolve(); await restored; await controller.dispose(); }
});

test('cancelled restore preserves both cancellation and late lease cleanup failure', async () => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter });
  const abort = new AbortController();
  const cleanupFailure = new Error('lease release failed');
  try {
    const [result] = await Promise.allSettled([controller.restoreSession({ name: 'owned', signal: abort.signal,
      async acquire() {
        abort.abort(0);
        return { lease: { ...host.lease, async release() { await host.lease.release(); throw cleanupFailure; } } };
      },
    })]);
    assert.equal(result!.status, 'rejected');
    if (result!.status === 'rejected') {
      assert.ok(result!.reason instanceof AggregateError);
      assert.deepEqual(result!.reason.errors, [0, cleanupFailure]);
    }
    assert.equal(host.calls.releases, 1);
    assert.deepEqual(controller.inspectSessions(), []);
  } finally { await Promise.allSettled([controller.dispose()]); }
});

test('pending restore owns capacity and cancelled same-name queue entries never acquire', async () => {
  const host = browser();
  const entered = deferred();
  const release = deferred();
  const abort = new AbortController();
  const controller = createPlaywrightController({ adapter: host.adapter, limits: { maxSessions: 1 } });
  const first = controller.restoreSession({ name: 'owned', async acquire() {
    entered.resolve(); await release.promise; return { lease: host.lease, selectedPage: host.page };
  } });
  await entered.promise;
  const queued = Promise.allSettled([controller.restoreSession({ name: 'owned', signal: abort.signal,
    async acquire() { assert.fail('cancelled queued restore must not acquire'); },
  })]);
  try {
    await assert.rejects(controller.restoreSession({ name: 'other', async acquire() {
      assert.fail('capacity rejection must precede acquisition');
    } }), /capacity/);
    abort.abort(0);
    release.resolve();
    await first;
    assert.deepEqual(await queued, [{ status: 'rejected', reason: 0 }]);
    assert.equal(controller.inspectSessions()[0]!.name, 'owned');
    assert.equal(host.calls.releases, 0);
  } finally { release.resolve(); await Promise.allSettled([first, queued]); await controller.dispose(); }
});

test('expiry during reconnect retires the delivered lease and restores capacity', async context => {
  const host = browser();
  let now = 1000;
  context.mock.method(Date, 'now', () => now);
  const controller = createPlaywrightController({ adapter: host.adapter, limits: { maxSessions: 1 } });
  try {
    await assert.rejects(controller.restoreSession({ name: 'expired', expiresAt: 1001, async acquire() {
      now = 1001;
      return { lease: host.lease, selectedPage: host.page };
    } }), /expired/);
    assert.equal(host.calls.releases, 1);
    assert.deepEqual(controller.inspectSessions(), []);
    const next = browser();
    await controller.restoreSession({ name: 'next', async acquire() { return { lease: next.lease }; } });
    assert.equal(controller.inspectSessions()[0]!.name, 'next');
  } finally { await controller.dispose(); }
});

test('expired session cleanup completes before replacement acquisition is admitted', async context => {
  const host = browser();
  let now = 1000;
  context.mock.method(Date, 'now', () => now);
  const entered = deferred();
  const release = deferred();
  const controller = createPlaywrightController({ adapter: host.adapter, limits: { maxSessions: 1 } });
  await controller.restoreSession({ name: 'old', expiresAt: 1001, async acquire() { return {
    lease: { ...host.lease, async release() { entered.resolve(); await release.promise; await host.lease.release(); } },
  }; } });
  now = 1001;
  assert.deepEqual(controller.inspectSessions(), []);
  const next = browser();
  let acquisitions = 0;
  const restoring = controller.restoreSession({ name: 'next', async acquire() { acquisitions++; return { lease: next.lease }; } });
  try {
    await entered.promise;
    await nextTurn();
    assert.equal(acquisitions, 0);
  } finally { release.resolve(); await restoring; await controller.dispose(); }
  assert.equal(host.calls.releases, 1);
  assert.equal(next.calls.releases, 1);
});

test('restore rejects a lease without release rather than publishing an unretirable checkpoint', async () => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter });
  const { release: ignoredRelease, ...invalid } = host.lease;
  try {
    await assert.rejects(controller.restoreSession({ name: 'invalid', async acquire() {
      return { lease: invalid as PlaywrightLease, selectedPage: host.page };
    } }));
    assert.deepEqual(controller.inspectSessions(), []);
  } finally { await Promise.allSettled([controller.dispose()]); }
});

test('selected page disappearing during restore cannot be accepted from a stale pages snapshot', async context => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter });
  context.mock.method(host.context, 'pages', () => {
    const captured = [...host.pages];
    queueMicrotask(() => { host.pages.length = 0; host.pageEvents.emit('close'); });
    return captured;
  });
  try {
    await assert.rejects(controller.restoreSession({ name: 'owned', async acquire() {
      return { lease: host.lease, selectedPage: host.page };
    } }));
    assert.equal(host.calls.releases, 1);
    assert.deepEqual(controller.inspectSessions(), []);
  } finally { await controller.dispose(); }
});

test('restored session page-detachment error must not skip owned lease release', async context => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter });
  await controller.restoreSession({ name: 'owned', async acquire() { return { lease: host.lease, selectedPage: host.page }; } });
  const failure = new Error('page listener detachment failed');
  context.mock.method(host.page, 'off', () => { throw failure; });
  const [disposal] = await Promise.allSettled([controller.dispose()]);
  assert.equal(disposal!.status, 'rejected');
  assert.equal(host.calls.releases, 1, 'other cleanup must run even when page.off throws');
  assert.equal(host.closedListeners.size, 0);
  assert.deepEqual(controller.inspectSessions(), []);
});

test('synchronous loss notification during restore retires exactly once and never publishes', async () => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter });
  try {
    await assert.rejects(controller.restoreSession({ name: 'owned', async acquire() { return {
      lease: { ...host.lease, onClosed(listener) {
        const unsubscribe = host.lease.onClosed(listener);
        listener();
        return unsubscribe;
      } }, selectedPage: host.page,
    }; } }), /closed/);
    assert.equal(host.calls.releases, 1);
    assert.equal(host.closedListeners.size, 0);
    assert.deepEqual(controller.inspectSessions(), []);
  } finally { await controller.dispose(); }
  assert.equal(host.calls.releases, 1);
});

test('restored tab overflow rejects before checkpointing and removes its loss listeners', async () => {
  const host = browser();
  host.pages.push(browser().page);
  const controller = createPlaywrightController({ adapter: host.adapter, limits: { maxTabs: 1 } });
  try {
    await assert.rejects(controller.restoreSession({ name: 'owned', async acquire() { return { lease: host.lease }; } }), /tab limit/);
    assert.deepEqual(controller.inspectSessions(), []);
    assert.equal(host.calls.releases, 1);
    assert.equal(host.contextEvents.listenerCount('page'), 0);
    assert.equal(host.closedListeners.size, 0);
  } finally { await controller.dispose(); }
});

test('same-name restoration after loss rejects old refs and ignores the old lease callback', async () => {
  const old = browser();
  const next = browser();
  const controller = createPlaywrightController({ adapter: old.adapter });
  try {
    await controller.restoreSession({ name: 'owned', async acquire() { return { lease: old.lease, selectedPage: old.page }; } });
    const snapshot = await run(controller, ['-s=owned', 'snapshot']);
    const reference = snapshot.split('[ref=')[1]?.split(']')[0];
    assert.ok(reference);
    old.closedHistory[0]!();
    await nextTurn();
    assert.equal(old.calls.releases, 1);
    await controller.restoreSession({ name: 'owned', async acquire() { return { lease: next.lease, selectedPage: next.page }; } });
    await run(controller, ['-s=owned', 'snapshot']);
    old.closedHistory[0]!();
    await assert.rejects(run(controller, ['-s=owned', 'click', reference]), /not found in the current page snapshot/);
    assert.equal(next.calls.clicks, 0);
    assert.equal(next.calls.releases, 0);
    assert.equal(controller.inspectSessions()[0]!.context, next.context);
    assert.equal(old.snapshot.disposedCapsules.length, old.snapshot.capsules.length);
  } finally { await controller.dispose(); }
});

test('checkpoint inspection does not retain a selected page after its close event', async () => {
  const host = browser();
  const controller = createPlaywrightController({ adapter: host.adapter });
  try {
    await controller.restoreSession({ name: 'owned', async acquire() { return { lease: host.lease, selectedPage: host.page }; } });
    const previous = controller.inspectSessions()[0]!;
    await host.page.close();
    assert.equal(previous.selectedPage, host.page, 'already issued checkpoints remain immutable snapshots');
    assert.equal(controller.inspectSessions()[0]!.selectedPage, undefined, 'new checkpoints must not select a closed tab');
    assert.equal(host.calls.releases, 0, 'page loss must not terminate its still-owned context');
  } finally { await controller.dispose(); }
});

test('CLI checkpoints remain host-only and guest commands cannot request restoration metadata', async () => {
  const host = browser();
  const secret = 'host-provider-private-token';
  Object.assign(host.context, { providerToken: secret });
  const cli = createPlaywrightCli({ adapter: host.adapter });
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) });
  shell.use(cli.plugin);
  try {
    await cli.restoreSession({ name: 'owned', expiresAt: Date.now() + 60_000, async acquire() {
      return { lease: host.lease, selectedPage: host.page };
    } });
    const checkpoints = cli.inspectSessions();
    assert.ok(Object.isFrozen(checkpoints));
    assert.ok(Object.isFrozen(checkpoints[0]));
    assert.deepEqual(Object.keys(checkpoints[0]!).sort(), ['context', 'expiresAt', 'name', 'selectedPage']);
    const output = await shell.exec('playwright-cli list');
    assert.equal(output.exitCode, 0);
    assert.equal(output.stdout, '### Browsers\n- owned:\n  - status: open\n');
    for (const command of ['restore-session', 'inspect-sessions']) {
      const refused = await shell.exec(`playwright-cli ${command}`);
      assert.equal(refused.exitCode, 1);
      assert.ok(!`${refused.stdout}${refused.stderr}`.includes(secret));
    }
    const help = await shell.exec('playwright-cli --help');
    assert.ok(!help.stdout.includes(secret));
    assert.ok(!help.stdout.includes('restoreSession'));
    assert.equal(host.calls.acquisitions, 0);
    assert.equal(host.calls.newPages, 0);
  } finally { await shell.dispose(); }
  assert.equal(host.calls.releases, 1);
});

test('expired-session cleanup failure does not settle restoration before sibling lease cleanup finishes', async context => {
  const failed = browser();
  const delayed = browser();
  const cleanupFailure = new Error('first expired lease cleanup failed');
  const cleanupEntered = deferred();
  const cleanupRelease = deferred();
  let now = 1000;
  context.mock.method(Date, 'now', () => now);
  const controller = createPlaywrightController({ adapter: failed.adapter, limits: { maxSessions: 2 } });
  await controller.restoreSession({ name: 'failed', expiresAt: 1001, async acquire() { return {
    lease: { ...failed.lease, async release() { await failed.lease.release(); throw cleanupFailure; } },
  }; } });
  await controller.restoreSession({ name: 'delayed', expiresAt: 1001, async acquire() { return {
    lease: { ...delayed.lease, async release() {
      cleanupEntered.resolve();
      await cleanupRelease.promise;
      await delayed.lease.release();
    } },
  }; } });
  now = 1001;
  let acquisitions = 0;
  let settled = false;
  const result = Promise.allSettled([controller.restoreSession({ name: 'next', async acquire() {
    acquisitions++;
    assert.fail('failed expiry cleanup must not admit another lease');
  } })]);
  void result.then(() => { settled = true; });
  try {
    await cleanupEntered.promise;
    await nextTurn();
    assert.equal(failed.calls.releases, 1);
    assert.equal(delayed.calls.releases, 0);
    assert.equal(acquisitions, 0);
    assert.equal(settled, false, 'restoration must drain every admitted expired lease before reporting cleanup failure');
  } finally {
    cleanupRelease.resolve();
    await result;
    await Promise.allSettled([controller.dispose()]);
  }
  const [outcome] = await result;
  assert.equal(outcome!.status, 'rejected');
  if (outcome!.status === 'rejected') {
    assert.ok(outcome!.reason === cleanupFailure
      || outcome!.reason instanceof AggregateError && outcome!.reason.errors.includes(cleanupFailure));
  }
  assert.equal(failed.calls.releases, 2, 'disposal retries the previously failed expired lease');
  assert.equal(delayed.calls.releases, 1);
  assert.equal(acquisitions, 0);
});

test('in-memory operation receipts have optional count and age ceilings', async () => {
  for (const bounded of [false, true]) {
    const host = browser();
    let now = 0;
    const controller = createPlaywrightController({ adapter: host.adapter, operationClock: () => now,
      ...(bounded ? { limits: { maxOperationOutcomes: 16, maxOperationOutcomeAgeMs: 100 } } : {}) });
    try {
      for (let index = 0; index < 17; index++) {
        await assert.rejects(controller.run({ args: [`-s=receipt${index}`, 'press', 'Enter'], operationId: `operation${index}`,
          env: {}, signal: new AbortController().signal, async write() {} }));
      }
      assert.equal((await controller.inspectRecovery({ name: 'receipt0' })).operation?.operationId, bounded ? undefined : 'operation0');
      now = 24 * 60 * 60 * 1000 + 1;
      assert.equal((await controller.inspectRecovery({ name: 'receipt16' })).operation?.operationId, bounded ? undefined : 'operation16');
    } finally { await controller.dispose(); }
  }
});

test('standard commands report a reconstructed page and continue only after explicit navigation', async () => {
  const host = browser();
  let restores = 0;
  const navigations: string[] = [];
  const outcomes: string[] = [];
  Object.assign(host.page, { async goto(url: string) { navigations.push(url); } });
  const cli = createPlaywrightCli({ adapter: host.adapter, persistence: {
    async recordOperation({ operation }) { outcomes.push(operation.status); },
    async restore() { restores++; return { lease: host.lease, selectedPage: host.page, livePageStateLost: true }; },
    async checkpoint() {}, async close() {}, async delete() {},
  } });
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(cli.plugin);
  try {
    for (const command of ['snapshot', 'click e123', 'press Enter', 'eval "() => fetch(\'/submit\', {method: \'POST\'})"']) {
      const result = await shell.exec(`playwright-cli -s owned ${command}`);
      assert.equal(result.exitCode, 1, result.stdout);
      assert.match(result.stdout + result.stderr, /Previous page is unavailable/);
      assert.match(result.stdout + result.stderr, /playwright-cli -s owned goto/);
      assert.doesNotMatch(result.stdout + result.stderr, /playwright-recovery|livePageStateLost/);
    }
    assert.equal(restores, 1, 'retain the restored context between refused actions');
    assert.deepEqual(outcomes, Array.from({ length: 4 }, () => ['running', 'completed']).flat(), 'known refusals must not introduce uncertain effects');
    assert.equal(host.calls.clicks, 0);
    assert.deepEqual(navigations, [], 'never replay a saved or uncertain navigation');
    const navigated = await shell.exec('playwright-cli -s owned goto https://example.test/status');
    assert.equal(navigated.exitCode, 0, navigated.stdout + navigated.stderr);
    assert.deepEqual(navigations, ['https://example.test/status']);
    const snapshot = await shell.exec('playwright-cli -s owned snapshot');
    assert.equal(snapshot.exitCode, 0, snapshot.stdout + snapshot.stderr);
    assert.match(snapshot.stdout, /Save/);
    const stale = await shell.exec('playwright-cli -s owned click e123');
    assert.equal(stale.exitCode, 1);
    assert.equal(host.calls.clicks, 0);
    assert.equal((await shell.exec('playwright-cli -s owned close')).exitCode, 0);
    assert.equal((await shell.exec('playwright-cli -s owned snapshot')).exitCode, 1);
    assert.equal(restores, 1, 'explicit close must suppress restoration');
    assert.equal((await shell.exec('playwright-cli -s owned delete-data')).exitCode, 0);
    assert.equal((await shell.exec('playwright-cli -s owned snapshot')).exitCode, 1);
    assert.equal(restores, 1, 'delete must not resurrect a saved session');
  } finally { await shell.dispose(); await cli.dispose(); }
});

test('standard snapshot reconnects a retained page without replaying its effects', async () => {
  const host = browser();
  let restores = 0;
  const cli = createPlaywrightCli({ adapter: host.adapter, persistence: {
    async restore() { restores++; return { lease: host.lease, selectedPage: host.page }; },
    async checkpoint() {}, async delete() {},
  } });
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(cli.plugin);
  try {
    const first = await shell.exec('playwright-cli -s owned snapshot');
    assert.equal(first.exitCode, 0, first.stdout + first.stderr);
    const ref = first.stdout.split('[ref=')[1]?.split(']')[0];
    assert.ok(ref);
    const clicked = await shell.exec(`playwright-cli -s owned click ${ref}`);
    assert.equal(clicked.exitCode, 0, clicked.stdout + clicked.stderr);
    assert.equal(host.calls.clicks, 1);
    const inspected = await shell.exec('playwright-cli -s owned snapshot');
    assert.equal(inspected.exitCode, 0);
    assert.match(inspected.stdout, /Save/);
    assert.equal(host.calls.clicks, 1, 'inspection must not repeat the preceding effect');
    assert.equal(restores, 1);
    assert.equal(cli.inspectSessions()[0]!.selectedPage, host.page);
    assert.equal(host.calls.acquisitions, 0);
  } finally { await shell.dispose(); await cli.dispose(); }
});

test('authorized initializer navigation establishes the replacement document', async () => {
  const host = browser();
  Object.assign(host.page, { mainFrame: () => host.snapshot.frame });
  const controller = createPlaywrightController({ adapter: host.adapter, persistence: {
    async restore() { return { lease: host.lease, selectedPage: host.page, livePageStateLost: true,
      async initialize() { host.pageEvents.emit('framenavigated', host.snapshot.frame); } }; },
    async checkpoint() {}, async delete() {},
  } });
  try { assert.match(await run(controller, ['-s=owned', 'snapshot']), /Save/); }
  finally { await controller.dispose(); }
});

test('restored tabs require their own main-document navigation and remain selectable', async () => {
  const host = browser();
  const other = browser();
  Object.assign(other.page, { mainFrame: () => other.snapshot.frame });
  host.pages.push(other.page);
  const cli = createPlaywrightCli({ adapter: host.adapter, persistence: {
    async restore() { return { lease: host.lease, selectedPage: host.page, livePageStateLost: true }; },
    async checkpoint() {}, async delete() {},
  } });
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(cli.plugin);
  try {
    assert.equal((await shell.exec('playwright-cli -s owned goto https://example.test/status')).exitCode, 0);
    const selected = await shell.exec('playwright-cli -s owned tab-select 1');
    assert.equal(selected.exitCode, 0);
    assert.match(selected.stdout + selected.stderr, /Previous page is unavailable/);
    assert.equal(cli.inspectSessions()[0]!.selectedPage, other.page, 'selection completes without presenting a reconstructed snapshot');
    other.pageEvents.emit('framenavigated', host.snapshot.frame);
    assert.equal((await shell.exec('playwright-cli -s owned snapshot')).exitCode, 1, 'a child document cannot establish the main page');
    other.pageEvents.emit('framenavigated', other.snapshot.frame);
    assert.equal((await shell.exec('playwright-cli -s owned snapshot')).exitCode, 0, 'viewer navigation makes the new document available');
    await other.page.close();
    assert.equal((await shell.exec('playwright-cli -s owned tab-select 0')).exitCode, 0, 'a closed selected page must not prevent selecting the remaining page');
    assert.equal(host.calls.clicks + other.calls.clicks, 0);
  } finally { await shell.dispose(); await cli.dispose(); }
});

test('closing a restored tab reports and checkpoints the completed close without a replacement snapshot', async () => {
  const host = browser();
  const other = browser();
  host.pages.push(other.page);
  const checkpoints: PlaywrightPage[][] = [];
  const cli = createPlaywrightCli({ adapter: host.adapter, persistence: {
    async restore() { return { lease: host.lease, selectedPage: host.page, livePageStateLost: true }; },
    async checkpoint(session) { checkpoints.push([...session.context.pages()]); }, async delete() {},
  } });
  const shell = new Shell({ fs: (createMemoryFuseFileSystem()) }).use(cli.plugin);
  try {
    const closed = await shell.exec('playwright-cli -s owned tab-close 0');
    assert.equal(closed.exitCode, 0, closed.stdout + closed.stderr);
    assert.match(closed.stdout, /Tab 0 closed/);
    assert.doesNotMatch(closed.stdout + closed.stderr, /not executed|Snapshot/);
    assert.deepEqual(host.pages, [other.page]);
    assert.deepEqual(checkpoints.at(-1), [other.page]);
    assert.equal(cli.inspectSessions()[0]!.selectedPage, other.page);
    assert.equal((await shell.exec('playwright-cli -s owned snapshot')).exitCode, 1);
    assert.deepEqual(host.pages, [other.page]);
  } finally { await shell.dispose(); await cli.dispose(); }
});
