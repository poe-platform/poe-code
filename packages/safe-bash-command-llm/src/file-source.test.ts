import assert from 'node:assert/strict';
import test from 'node:test';
import { createMemoryFuseFileSystem, writeFuseFile } from '@poe-code/safe-fs/core';
import { statFusePath } from '@poe-code/safe-fs/runtime-core';
import { fileSource } from './file-source.js';

test('retained attachment streams every byte including tail without whole-file reads', async () => {
  const backing = createMemoryFuseFileSystem();
  const size = 16 * 1024 * 1024 + 7;
  await writeFuseFile(backing, '/attachment', new Uint8Array(size).fill(97));
  let largestRead = 0, closes = 0;
  const core = backing;
  const fs = {...core, async release(...args: Parameters<typeof core.release>) {closes++; await core.release(...args);},
    async read(...args: Parameters<typeof core.read>) {largestRead = Math.max(largestRead,args[3]); return core.read(...args);}};
  const source = await fileSource({fs, path:'/attachment', signal: new AbortController().signal});
  let received = 0;
  for await (const bytes of source.bytes) {assert.ok(bytes.byteLength <= 16384); assert.equal(bytes[0], 97); assert.equal(bytes.at(-1), 97); received += bytes.byteLength;}
  await source.dispose(); await source.dispose();
  assert.deepEqual({received,largestRead,closes}, {received:size,largestRead:16384,closes:1});
});

test('retained attachment detects mutation before emitting changed bytes', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/attachment', new Uint8Array(32768).fill(97));
  const source = await fileSource({fs:fs,path:'/attachment',signal:new AbortController().signal});
  const iterator = source.bytes[Symbol.asyncIterator]();
  assert.equal((await iterator.next()).value?.byteLength, 16384);
  await writeFuseFile(fs, '/attachment', new Uint8Array(32768).fill(98));
  await assert.rejects(iterator.next(), /attachment changed/);
  await source.dispose();
});

test('disposing a lease independently of a stalled read prevents late bytes', async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, '/attachment', Uint8Array.of(97));
  let started!: () => void, finish!: (value: Uint8Array) => void, closes = 0;
  const admitted = new Promise<void>(resolve => {started = resolve;});
  const core = backing;
  const fs = {...core, async release(...args: Parameters<typeof core.release>) {closes++; await core.release(...args);},
    read() {started(); return new Promise<Uint8Array>(resolve => {finish = resolve;});}};
  const source = await fileSource({fs,path:'/attachment',signal:new AbortController().signal});
  const pending = source.bytes[Symbol.asyncIterator]().next();
  await admitted;
  await source.dispose();
  assert.equal(closes,1);
  const rejected = assert.rejects(pending,/source is closed/);
  finish(Uint8Array.of(97));
  await rejected;
});

test('version support and known byte limit reject before opening', async () => {
  const backing = createMemoryFuseFileSystem();
  await writeFuseFile(backing, '/attachment',new Uint8Array(32));
  const core=backing;let opens = 0;
  const fs={...core, async open() {opens++; throw new Error('must not open');}};
  await assert.rejects(fileSource({fs,path:'/attachment',signal:new AbortController().signal,maxBytes:31}),/input byte limit/);
  const unsupported={...fs, async lookup(...args:Parameters<typeof core.lookup>) {
    const entry=await core.lookup(...args);const {revision: ignoredRevision,...attr}=entry.attr;return {...entry,attr};
  }};
  await assert.rejects(fileSource({fs:unsupported,path:'/attachment',signal:new AbortController().signal}),/version observation/);
  assert.equal(opens,0);
});

test('admission rejects mutation between CLI size accounting and lease acquisition', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/attachment', Uint8Array.of(97));
  const expectedStat = await statFusePath(fs, '/attachment');
  await writeFuseFile(fs, '/attachment', Uint8Array.of(98, 99));
  await assert.rejects(fileSource({ fs:fs, path: '/attachment', signal: new AbortController().signal, expectedStat }), /attachment changed/);
});
