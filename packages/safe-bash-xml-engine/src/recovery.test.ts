import { beforeEach, afterEach, mock } from "node:test";
import { PagedStorageCache } from "@poe-code/safe-fs/storage";
import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, readFuseDirectory } from '@poe-code/safe-fs';
import { parseXmlRecovery } from './recovery.js';
import { XmlBudget, resolveXmlQueryLimits } from './limits.js';

// Force backing IO with a small explicit test budget, independent of the production default.
beforeEach(() => {
  const cache = new PagedStorageCache(4), acquire = PagedStorageCache.prototype.acquire;
  mock.method(PagedStorageCache.prototype, "acquire", function (this: PagedStorageCache) {
    Reflect.set(this, "maxPages", Reflect.get(cache, "maxPages"));
    assert.ok(this.residentBytes <= 4 * this.pageBytes);
    return acquire.call(this);
  });
});
afterEach(() => mock.restoreAll());

for (const recovery of [true, false]) for (const outcome of ['success', 'source', 'write', 'read', 'cancel', 'consumer', 'invalid'] as const)
test(`XML source uses bounded injected backing and retires it: recovery=${recovery}, ${outcome}`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error(outcome);

  let opened = 0, closed = 0, writes = 0, reads = 0, outstanding = 0, sourceClosed = false, elements = 0;
  const injected = {
    ...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const created = await fs.createAnonymous!(...args);
      opened++;
      return created;
    },
    async write(...values: Parameters<NonNullable<typeof fs.write>>) {
      outstanding += values[3].byteLength;
      writes++;
      assert.ok(outstanding <= 16384);
      try {
        await Promise.resolve();
        if (outcome === "write") throw failure;
        if (outcome === "cancel") controller.abort(failure);
        return await fs.write!(...values);
      } finally {
        outstanding -= values[3].byteLength;
      }
    },
    async read(...values: Parameters<typeof fs.read>) {
      outstanding += values[3];
      reads++;
      assert.ok(outstanding <= 16384);
      try {
        await Promise.resolve();
        if (outcome === "read") throw failure;
        return await fs.read(...values);
      } finally {
        outstanding -= values[3];
      }
    },
    async release(...args: Parameters<typeof fs.release>) {
      closed++;
      await fs.release(...args);
    }
  };
  const source = { async *[Symbol.asyncIterator]() {
    try {
      yield '<r>';
      const record = '<x>' + 'a'.repeat(512) + '</x>';
      for (let index = 0; index < 256; index++) yield record;
      if (outcome === 'source') throw failure;
      if (outcome === 'invalid') yield '\uD800';
      if (!recovery) yield '</r>';
    } finally { sourceClosed = true; }
  } };
  const messages: string[] = [];
  const operation = parseXmlRecovery(source, { fs: injected, cwd: '/', env: {}, signal: controller.signal },
    new XmlBudget(resolveXmlQueryLimits(), controller.signal, async () => {}), recovery ? message => messages.push(message) : undefined, async event => {
      await Promise.resolve();
      if (event.type === 'open') elements++;
      if (outcome === 'consumer' && (recovery || elements >= 201)) throw failure;
    });
  if (outcome === 'success') {
    const root = await operation;
    assert.equal(elements, 257);
    assert.deepEqual(root.children, []);
    assert.deepEqual(messages, recovery ? ['incomplete document'] : []);
    assert.ok(reads > 0);
  } else if (outcome === 'invalid') await assert.rejects(operation, /invalid character/);
  else await assert.rejects(operation, error => error === failure);
  assert.ok(writes > 0);
  assert.ok(opened >= 1 && opened <= 2); assert.equal(closed, opened);
  assert.equal(outstanding, 0); assert.equal(sourceClosed, true);
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});

test('recovery retains normalization work accounting at a split surrogate boundary', async () => {
  const { parseXmlSteps } = await import('@poe-code/safe-fs/core');
  const input = '<r>' + 'a'.repeat(508) + '😀</r>';
  let expected = 0;
  for (const work of parseXmlSteps(input, { retainTree: false, recover() {} })) expected += work;
  const signal = new AbortController().signal;
  const budget = new XmlBudget(resolveXmlQueryLimits({ maxSteps: expected }), signal, async () => {});
  const root = await parseXmlRecovery([input], { fs: createMemoryFuseFileSystem(), cwd: '/', env: {}, signal }, budget, () => {});
  assert.equal(root.name, 'r');
});

for (const outcome of ['success', 'cancel', 'read'] as const) test(`recovery ancestry spills even when source fits in cache (${outcome})`, async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController(), failure = new Error('ancestry storage stopped');

  let writes = 0, opened = 0, closed = 0, closes = 0;
  const injected = {
    ...fs,
    async createAnonymous(...args: Parameters<NonNullable<typeof fs.createAnonymous>>) {
      const created = await fs.createAnonymous!(...args);
      opened++;
      return created;
    },
    async write(...values: Parameters<NonNullable<typeof fs.write>>) {
      writes++;
      assert.ok(values[3].length <= 16384);
      if (outcome === "cancel") controller.abort(failure);
      return fs.write!(...values);
    },
    async read(...values: Parameters<typeof fs.read>) {
      if (outcome === "read" && closes > 0 && values[2] !== null && values[2] >= 32768) throw failure;
      return fs.read(...values);
    },
    async release(...args: Parameters<typeof fs.release>) {
      closed++;
      await fs.release(...args);
    }
  };
  const depth = 600;
  const source = { async *[Symbol.asyncIterator]() {
    for (let index = 0; index < depth; index++) yield `<p:x xmlns:p="urn:${index}">`;
  } };
  const operation = parseXmlRecovery(source, { fs: injected, cwd: '/', env: {}, signal: controller.signal },
    new XmlBudget(resolveXmlQueryLimits(), controller.signal, async () => {}), () => {}, async event => {
      if (event.type === 'close') {
        assert.equal(event.element.namespace, `urn:${depth - ++closes}`);
        assert.equal(event.parent?.namespace, closes < depth ? `urn:${depth - closes - 1}` : undefined);
      }
    });
  if (outcome !== 'success') await assert.rejects(operation, error => error === failure);
  else { await operation; assert.equal(closes, depth); }
  assert.ok(writes > 0, 'parser ancestry must reach injected backing even for a source smaller than 64 KiB');
  assert.equal(opened, 1); assert.equal(closed, opened);
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});

for (const kind of ["text", "cdata", "comment", "processing-instruction"]) for (const recover of [false, true]) test(`${kind} fragment consumer failure retires backing (recover=${recover})`, async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;

  const failure = new Error('fragment stopped');
  let events = 0;
  const operation = parseXmlRecovery((function* () {
    yield kind === 'cdata' ? '<r><![CDATA[' : kind === 'comment' ? '<r><!--' : kind === 'processing-instruction' ? '<r><?target ' : '<r>';
    const chunk = 'a'.repeat(512);
    for (let index = 0; index < 160; index++) yield chunk;
    yield kind === 'cdata' ? ']]></r>' : kind === 'comment' ? '--></r>' : kind === 'processing-instruction' ? '?></r>' : '</r>';
  })(), { fs, cwd: '/', env: {}, signal }, new XmlBudget(resolveXmlQueryLimits(), signal, async () => {}),
  recover ? () => {} : undefined, async event => {
    if (event.type !== 'content') return;
    assert.ok(event.content.text.length <= 512);
    assert.equal(event.continuation === true, events > 0);
    await Promise.resolve();
    if (++events === 2) throw failure;
  });
  await assert.rejects(operation, error => error === failure);
  assert.equal(events, 2);
  assert.deepEqual(await readFuseDirectory(fs, '/'), []);
});
