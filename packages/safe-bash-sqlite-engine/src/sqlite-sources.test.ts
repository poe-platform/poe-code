import { type FuseFileSystem, type FuseRevision, symlinkFusePath, renameFusePath } from '@poe-code/safe-fs/core';
import { createMemoryFuseFileSystem, mkdirFusePath, readFuseFile, writeFuseFile } from '@poe-code/safe-fs/core';
import assert from 'node:assert/strict';
import test from 'node:test';

import {FsError} from 'safe-bash-contracts';
import {acquireSqliteSources} from './sqlite-sources.js';
import {publishSqliteSnapshot} from './sqlite-publication.js';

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


test('SQLite retains a real snapshot image while publication guards the acquired namespace receipt', async () => {
 const memory=createMemoryFuseFileSystem(),content=new Uint8Array([1,2,3,4,5]);
 await writeFuseFile(memory,'/db',content);
 const entry=await memory.lookup(memory.root,new TextEncoder().encode('db'));
 const snapshot=await memory.openSnapshot!(entry.ino),writer=await memory.open(entry.ino,{access:'readwrite'});
 await memory.setattr!(entry.ino,{size:1n},writer);
 await memory.write!(entry.ino,writer,0n,new Uint8Array([9]));await memory.release(entry.ino,writer);
 const namespace=await memory.getattr(entry.ino);
 await assert.rejects(memory.getattr(entry.ino,snapshot,{expected:namespace.revision!}),{code:'EAGAIN'});
 let publishedExpected:FuseRevision|null|undefined;
 const fs:FuseFileSystem={...memory,
  async open(ino,options){assert.equal(ino,entry.ino);options?.signal?.throwIfAborted();return snapshot;},
  async publish(parent,name,source,options){publishedExpected=options.expected;return memory.publish!(parent,name,source,options);},
 };
 let sources:Awaited<ReturnType<typeof acquireSqliteSources>>|undefined;
 try {
  sources=await acquireSqliteSources(fs,'/db',signal);
  const source=sources.database!;
  assert.equal(source.stat.size,5n);
  await memory.getattr(entry.ino,snapshot,{expected:source.stat.revision!});
  assert.deepEqual(await source.file.read(0n,10),content);
  const result=await publishSqliteSnapshot({fs,snapshot:source.file,sources,signal,patches:[]});
  assert.equal(publishedExpected,sources.target.entry!.attr.revision);
  assert.deepEqual(await readFuseFile(memory,'/db'),content);
  await memory.forget(result.ino,1);
 } finally {await sources?.close();await memory.forget(entry.ino,1);await memory.destroy();}
});

test('SQLite detects changes to a selected private image without confusing namespace or cancellation receipts', async () => {
 const memory=createMemoryFuseFileSystem();await writeFuseFile(memory,'/db',new Uint8Array([9]));
 const entry=await memory.lookup(memory.root,new TextEncoder().encode('db'));
 const privateFile=await memory.createAnonymous!(memory.root,0o600);
 await memory.write!(privateFile.ino,privateFile.fh,0n,new Uint8Array([1,2,3]));
 const fs:FuseFileSystem={...memory,
  async open(ino,options){assert.equal(ino,entry.ino);options?.signal?.throwIfAborted();return privateFile.fh;},
  getattr:(ino,fh,options)=>memory.getattr(fh===privateFile.fh?privateFile.ino:ino,fh,options),
  fileInfo:(_ino,fh,options)=>memory.fileInfo!(privateFile.ino,fh,options),
  read:(_ino,fh,offset,count,options)=>memory.read(privateFile.ino,fh,offset,count,options),
  release:(_ino,fh,options)=>memory.release(privateFile.ino,fh,options),
 };
 let sources:Awaited<ReturnType<typeof acquireSqliteSources>>|undefined;
 try {
  sources=await acquireSqliteSources(fs,'/db',signal);
  const source=sources.database!;
  assert.equal(source.stat.size,3n);
  assert.deepEqual(await source.file.read(0n,3),new Uint8Array([1,2,3]));
  await memory.write!(privateFile.ino,privateFile.fh,0n,new Uint8Array([4,5,6]));
  await sources.validate();
  await assert.rejects(source.file.stat(),{code:'EBUSY'});
  await assert.rejects(source.file.read(0n,3),{code:'EBUSY'});
  const reason=new FsError('EAGAIN'),cancelled=AbortSignal.abort(reason);
  await assert.rejects(source.file.read(0n,3,{signal:cancelled}),error=>error===reason);
 } finally {await sources?.close();await memory.forget(privateFile.ino,1);await memory.forget(entry.ino,1);await memory.destroy();}
});

test('SQLite refuses a selected handle that cannot supply a retained revision', async () => {
 const memory=createMemoryFuseFileSystem();await writeFuseFile(memory,'/db',new Uint8Array([1]));
 const cancellation=new AbortController(),reason=new FsError('EAGAIN');let cancel=false;
 const fs:FuseFileSystem={...memory,async getattr(ino,fh,options){
  const attr=await memory.getattr(ino,fh,options);
  if(fh===undefined)return attr;
  if(cancel)cancellation.abort(reason);
  const {revision:ignoredRevision,...snapshot}=attr;return snapshot;
 }};
 try {
  await assert.rejects(acquireSqliteSources(fs,'/db',signal),{code:'ENOTSUP'});
  cancel=true;
  await assert.rejects(acquireSqliteSources(fs,'/db',cancellation.signal),error=>error===reason);
 } finally {await memory.destroy();}
});
