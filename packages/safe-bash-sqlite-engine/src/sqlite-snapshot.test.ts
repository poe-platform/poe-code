import assert from 'node:assert/strict';
import test from 'node:test';
import { FsError, type FuseRevision, type FuseStat } from 'safe-bash-contracts';
import type { SqliteReadHandle } from './file-io.js';
import { createMemoryFuseFileSystem } from '@poe-code/safe-fs/core';
import { createSqliteWalSnapshot } from './sqlite-wal.js';
import { findSqliteRecord } from './sqlite-pages.js';
import { verifySqliteSnapshot } from './sqlite-snapshot.js';

const signal = new AbortController().signal;

function database(): Uint8Array {
  const bytes = new Uint8Array(512);
  bytes.set(new TextEncoder().encode('SQLite format 3\0'));
  bytes[16] = 2;
  bytes[100] = 13; bytes[104] = 1;
  bytes[108] = 1; bytes[109] = 252;
  bytes.set([2, 1, 2, 0], 508);
  return bytes;
}

test('record streams validate original receipts through their owner when each stat issues a fresh token', async () => {
  const bytes = database(), receipts = new WeakMap<FuseRevision, number>();
  let version = 0, guarded = 0;
  const metadata: FuseStat = { type:'file', size:512n, mode:0o600, nlink:1n, uid:0, gid:0, atimeNs:0n, mtimeNs:0n, ctimeNs:0n };
  const file: SqliteReadHandle = {
    async stat(options) {
      options?.signal?.throwIfAborted();
      if (options?.expected !== undefined) {
        guarded++;
        if (receipts.get(options.expected) !== version) throw new FsError('EAGAIN');
      }
      const revision = {} as FuseRevision;
      receipts.set(revision, version);
      return { ...metadata, revision };
    },
    async read(position, count) { return bytes.slice(Number(position), Number(position) + count); },
    async close() {},
  };
  const record = await findSqliteRecord(file, 1, 1n, new AbortController().signal);
  assert.ok(record);
  const chunks: Uint8Array[] = [];
  for await (const chunk of record.bytes()) chunks.push(chunk);
  assert.deepEqual(chunks, [new Uint8Array([2, 0])]);
  assert.ok(guarded > 0);
  version++;
  await assert.rejects(record.bytes()[Symbol.asyncIterator]().next(), { code:'EBUSY' });
});

test('snapshot metadata checks remain meaningful after backend revision validation', async () => {
  const original: FuseStat = { type:'file', size:512n, mode:0o600, nlink:1n, uid:0, gid:0, atimeNs:0n, mtimeNs:1n, ctimeNs:2n, revision:{} as FuseRevision };
  await verifySqliteSnapshot(() => ({ ...original, revision:{} as FuseRevision }), original, signal);
  for (const changes of [{ type:'directory' as const }, { size:513n }, { mtimeNs:2n }, { ctimeNs:3n }]) {
    await assert.rejects(verifySqliteSnapshot(() => ({ ...original, ...changes }), original, signal), { code:'EBUSY' });
  }
  const { revision: ignoredRevision, ...unsupported } = original;
  await assert.rejects(verifySqliteSnapshot(() => unsupported, unsupported, signal), { code:'EBUSY' });
  await assert.rejects(verifySqliteSnapshot(() => Promise.reject(new FsError('EAGAIN')), original, signal), error => error instanceof FsError && error.code === 'EBUSY' && error.message.includes('SQLite retained snapshot changed'));
  await assert.rejects(verifySqliteSnapshot(() => { throw new FsError('EAGAIN'); }, original, signal), { code:'EBUSY' });
  const cancelled = new AbortController(), reason = new FsError('EAGAIN');
  await assert.rejects(verifySqliteSnapshot(() => { cancelled.abort(reason); throw reason; }, original, cancelled.signal), error => error === reason);
  for (const reason of [new FsError('ENOTSUP'), new FsError('EBADF'), new Error('cancelled')]) {
    await assert.rejects(verifySqliteSnapshot(() => Promise.reject(reason), original, signal), error => error === reason);
  }
});


test('WAL scratch revisions are not file identity and resize preserves the original receipt', async () => {
  const fs=createMemoryFuseFileSystem(),signal=new AbortController().signal;
  const index=await fs.createAnonymous!(fs.root,0o600),original=await fs.getattr(index.ino,index.fh);
  const shared=original.revision!,bytes=database();
  const source=(content:Uint8Array):SqliteReadHandle=>({
    async stat(options) {
      options?.signal?.throwIfAborted();
      if(options?.expected!==undefined&&options.expected!==shared)throw new FsError('EAGAIN');
      return {...original,size:BigInt(content.length),revision:shared};
    },
    async read(position,count) {return content.slice(Number(position),Number(position)+count);},
    async close() {},
  });
  const setattr=fs.setattr!.bind(fs);let resizeReceipt:FuseRevision|undefined;
  fs.setattr=(ino,changes,fh,options)=>{resizeReceipt=options?.expected;return setattr(ino,changes,fh,options);};
  try {
    const snapshot=await createSqliteWalSnapshot(source(bytes),source(new Uint8Array()),{fs,ino:index.ino,fh:index.fh},{signal,maxIndexBytes:1024});
    assert.equal(resizeReceipt,shared);
    const stat=await snapshot.stat();
    assert.equal((await snapshot.stat({expected:stat.revision!})).size,512n);
    await assert.rejects(snapshot.stat({expected:shared}),{code:'EAGAIN'});
    assert.deepEqual(await snapshot.read(0n,20),bytes.slice(0,20));
    await fs.write!(index.ino,index.fh,0n,new Uint8Array([1]));
    await assert.rejects(snapshot.stat(),{code:'EBUSY'});
    await snapshot.close();
  } finally {await fs.release(index.ino,index.fh);await fs.forget(index.ino,1);await fs.destroy();}
});
