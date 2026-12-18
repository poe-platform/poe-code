import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs';
import { defaultStorageCacheBytes } from '@poe-code/safe-fs/storage';
import { IndexedDocument } from 'safe-bash-diff-engine/document';
import type { CommandContext } from 'safe-bash-contracts';
import { diff3DefaultLimits } from './behavior.js';
import { StoredWork } from './stored.js';

function context(): CommandContext {
  return { command: 'diff3', args: [], cwd: '/', env: {}, fs: createMemoryFuseFileSystem(),
    signal: new AbortController().signal, stdin: toByteSource(''),
    stdout: { async write() {} }, stderr: { async write() {} } };
}

for (const tokens of [0, 1]) test(`token limit ${tokens} stops at the first excess line and retires its iterator`, async t => {
  const work = new StoredWork(context(), { ...diff3DefaultLimits, tokens });
  const loads = t.mock.method(IndexedDocument.prototype, 'load');
  let pulls = 0, retired = 0;
  const source = { async *[Symbol.asyncIterator]() {
    try { for (let i = 0; i < 8; i++) { pulls++; yield Uint8Array.of(97, 10); } }
    finally { retired++; }
  } };
  try {
    await assert.rejects(work.load(source), { code: 'LIMIT', resource: 'tokens' });
    assert.equal(pulls, tokens + 1);
    assert.equal(retired, 1);
    assert.equal(work.tokens, tokens);
    const document = loads.mock.calls[0]!.this;
    assert.ok(document instanceof IndexedDocument);
    assert.equal(document.length, tokens);
    assert.equal(document.size, tokens * 2);
  } finally { await work.close(); }
  assert.equal(work.tokens, 0);
  assert.equal(work.retainedBytes, 0);
});

test('one large producer chunk cannot index or scan all its excess lines', async t => {
  const work = new StoredWork(context(), { ...diff3DefaultLimits, tokens: 1 });
  const loads = t.mock.method(IndexedDocument.prototype, 'load');
  try {
    await assert.rejects(work.load(toByteSource('\n'.repeat(65536))), { code: 'LIMIT', resource: 'tokens' });
    const document = loads.mock.calls[0]!.this;
    assert.ok(document instanceof IndexedDocument);
    assert.ok(document.length <= 1);
    assert.ok(document.size <= 16384);
    assert.ok(work.work <= 16384);
  } finally { await work.close(); }
});

test('empty chunks, split lines, CRLF and final unterminated lines count exactly once', async () => {
  for (const chunks of [[], ['', ''], ['a'], ['', 'a', '', 'b'], ['a', '\r', '\n', ''], ['\n'], ['a\nb']]) {
    const expected = chunks.join('') === '' ? 0 : chunks.join('') === 'a\nb' ? 2 : 1;
    const work = new StoredWork(context(), { ...diff3DefaultLimits, tokens: expected });
    try {
      const document = await work.load({ async *[Symbol.asyncIterator]() {
        for (const chunk of chunks) yield new TextEncoder().encode(chunk);
      } });
      assert.equal(document.length, expected);
      assert.equal(work.tokens, expected);
    } finally { await work.close(); }
  }
});

test('an excess unterminated line rejects without reading its remaining fragments', async () => {
  const work = new StoredWork(context(), { ...diff3DefaultLimits, tokens: 1 });
  let pulls = 0, retired = false;
  try {
    await assert.rejects(work.load({ async *[Symbol.asyncIterator]() {
      try {
        for (const chunk of ['a\n', 'b', 'c', 'd']) { pulls++; yield new TextEncoder().encode(chunk); }
      } finally { retired = true; }
    } }), { code: 'LIMIT', resource: 'tokens' });
    assert.equal(pulls, 2);
    assert.equal(retired, true);
  } finally { await work.close(); }
});

test('the token budget is cumulative across all three operands', async () => {
  for (const tokens of [2, 3]) {
    const work = new StoredWork(context(), { ...diff3DefaultLimits, tokens });
    try {
      await work.load(toByteSource('a\n'));
      await work.load(toByteSource('b'));
      assert.equal(work.tokens, 2);
      if (tokens === 2) await assert.rejects(work.load(toByteSource('c\n')), { code: 'LIMIT', resource: 'tokens' });
      else assert.equal((await work.load(toByteSource('c\n'))).length, 1);
      assert.equal(work.tokens, tokens);
    } finally { await work.close(); }
    assert.equal(work.tokens, 0);
  }
});

test('token rejection releases pages and spilled input storage', async t => {
  let retained = 0;
  const ctx = { ...context(), memoryBudget: {
    reserve(bytes: number) { retained += bytes; return () => { retained -= bytes; }; }
  } };
  const opened = t.mock.fn(ctx.fs.createAnonymous!);
  ctx.fs.createAnonymous = opened;
  const released = t.mock.method(ctx.fs, 'release');
  const work = new StoredWork(ctx, { ...diff3DefaultLimits, tokens: 1 });
  try {
    await assert.rejects(work.load({ async *[Symbol.asyncIterator]() {
      yield new Uint8Array(defaultStorageCacheBytes).fill(97);
      yield Uint8Array.of(10);
      yield Uint8Array.of(98);
    } }), { code: 'LIMIT', resource: 'tokens' });
    assert.ok(opened.mock.callCount() > 0);
  } finally { await work.close(); }
  assert.equal(released.mock.callCount(), opened.mock.callCount());
  assert.equal(retained, 0);
  assert.equal(work.tokens, 0);
  assert.equal(work.retainedBytes, 0);
});
