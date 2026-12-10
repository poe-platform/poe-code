import { type FuseRevision, symlinkFusePath, renameFusePath } from '@poe-code/safe-fs/core';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import {acquireSqliteSources} from './sqlite-sources.js';

const signal = new AbortController().signal;
test('native SQLite source set retains bytes and guards absent recovery files', async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, '/db', new Uint8Array([1,2,3]));
  const sources = await acquireSqliteSources(fs, '/db', signal);
  try {
    assert.equal(sources.database!.stat.size, 3n);
    assert.deepEqual(await sources.database!.file.read(1n, 2), new Uint8Array([2,3]));
    await writeFuseFile(fs, '/db-wal', new Uint8Array([4]));
    await assert.rejects(sources.database!.file.read(0n, 1), {code:'EAGAIN'});
  } finally { await sources.close(); }
  await assert.rejects(sources.database!.file.read(0n, 1), {code:'EBADF'});
});

test('native SQLite source guards cover aliases and final inode changes', async () => {
  const memory = createMemoryFuseFileSystem(), fs = memory;
  await mkdirFusePath(memory, '/real'); await writeFuseFile(memory, '/real/db', new Uint8Array([1]));
  await symlinkFusePath(memory, '/real/db', '/alias');
  const sources = await acquireSqliteSources(fs, '/alias', signal, {followFinalSymlink:true});
  try {
    assert.equal(sources.path, '/real/db');
    await renameFusePath(memory, '/real/db', '/retained');
    await writeFuseFile(memory, '/real/db', new Uint8Array([1]));
    await assert.rejects(sources.validate(), {code:'EAGAIN'});
    assert.deepEqual(await readFuseFile(fs, '/retained'), new Uint8Array([1]));
  } finally { await sources.close(); }
});

test('SQLite source acquisition refuses cores without atomic entry-set guards', async () => {
  const fs = {...createMemoryFuseFileSystem()}; delete fs.checkEntries;
  await assert.rejects(acquireSqliteSources(fs, '/db', signal), {code:'ENOTSUP'});
});


test('retained SQLite sources delegate every original and caller receipt to the selected handle backend', async () => {
 const fs=createMemoryFuseFileSystem();
 await writeFuseFile(fs,'/db',new Uint8Array([1,2,3]));
 const getattr=fs.getattr.bind(fs),receipts=new WeakMap<FuseRevision,FuseRevision>();
 let guarded=0;
 fs.getattr=async(ino,fh,options)=>{
  if(options?.expected!==undefined)guarded++;
  const attr=await getattr(ino,fh,{...options,...(options?.expected!==undefined?{expected:receipts.get(options.expected)??options.expected}:{})});
  if(!attr.revision)return attr;
  const revision={} as FuseRevision;receipts.set(revision,attr.revision);return {...attr,revision};
 };
 const sources=await acquireSqliteSources(fs,'/db',signal);
 try {
  const file=sources.database!.file,first=await file.stat();
  const second=await file.stat({expected:first.revision!});
  assert.notEqual(first.revision,second.revision);
  assert.deepEqual(await file.read(0n,3),new Uint8Array([1,2,3]));
  assert.ok(guarded>=5);
  await assert.rejects(file.stat({expected:{} as FuseRevision}),{code:'EAGAIN'});
 } finally {await sources.close();await fs.destroy();}
});
