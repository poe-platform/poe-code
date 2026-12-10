import assert from 'node:assert/strict';
import test from 'node:test';
import { type FuseRevision, type FuseFileHandle, resolveFusePath, createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseDirectory, openFuseFile, removeFusePath, readFuseFile, scopeFuseFileSystem, statFusePath } from '@poe-code/safe-fs/core';
import { createPrivateSqliteStorage } from './sqlite-private.js';

async function fixture() {
 const memory=createMemoryFuseFileSystem();await mkdirFusePath(memory, '/work');const controller=new AbortController();
 return {memory,fs:memory,controller};
}

test('private native unlink retires a name while open readers retain its anonymous inode',async()=>{
 const {memory,fs,controller}=await fixture();const storage=await createPrivateSqliteStorage({fs,directory:'/work',signal:controller.signal,maxFiles:1});
 const path=storage.directory+'/db',file=await openFuseFile(storage.fs,path,{flag:'wx',access:'readwrite'});
 await storage.fs.write!(file.ino,file.fh,0n,new Uint8Array([1,2,3]));await removeFusePath(storage.fs,path);
 const replacement=await openFuseFile(storage.fs,path,{flag:'wx',access:'readwrite'});
 await storage.fs.write!(replacement.ino,replacement.fh,0n,new Uint8Array([9]));
 assert.deepEqual(await storage.fs.read(file.ino,file.fh,0n,3),new Uint8Array([1,2,3]));
 assert.deepEqual(await readFuseFile(storage.fs,path),new Uint8Array([9]));
 await storage.close();assert.deepEqual(await readFuseDirectory(memory, '/work'),[]);
});

test('private names cannot be replaced through the caller namespace',async()=>{
 const {memory,fs,controller}=await fixture();const storage=await createPrivateSqliteStorage({fs,directory:'/work',signal:controller.signal,maxFiles:1});
 const path=storage.directory+'/db',file=await openFuseFile(storage.fs,path,{flag:'wx',access:'readwrite'});await file.release();
 await mkdirFusePath(memory, storage.directory);await writeFuseFile(memory, path,new Uint8Array([9]));
 await removeFusePath(storage.fs,path);await storage.close();
 assert.deepEqual(await readFuseFile(memory, path),new Uint8Array([9]));
});

test('private cleanup survives scope cancellation with outstanding handles',async()=>{
 const {memory,fs,controller}=await fixture(),scoped=scopeFuseFileSystem(fs,()=>{},controller.signal);
 const storage=await createPrivateSqliteStorage({fs:scoped,directory:'/work',signal:controller.signal,maxFiles:1});
 const file=await openFuseFile(storage.fs,storage.directory+'/db',{flag:'wx',access:'readwrite'});
 await storage.fs.write!(file.ino,file.fh,0n,new Uint8Array([1]));controller.abort(new Error('stop'));
 await storage.close();await scoped.destroy();assert.deepEqual(await readFuseDirectory(memory, '/work'),[]);
});

test('private storage denies outside paths, nested creation and bounded file-count overflow',async()=>{
 const {fs,controller}=await fixture();const storage=await createPrivateSqliteStorage({fs,directory:'/work',signal:controller.signal,maxFiles:1});
 try{
 for(const path of ['/outside',storage.directory+'/../escape',storage.directory+'/nested/file'])await assert.rejects(openFuseFile(storage.fs,path,{flag:'wx'}));
 const file=await openFuseFile(storage.fs,storage.directory+'/one',{flag:'wx'});await file.release();
 await assert.rejects(openFuseFile(storage.fs,storage.directory+'/two',{flag:'wx'}),{code:'EMFILE'});
 }finally{await storage.close();}
});

test('concurrent anonymous creation reserves the private file budget',async()=>{
 const {fs,controller}=await fixture();let release!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;}),admitted=new Promise<void>(resolve=>{entered=resolve;});
 const create=fs.createAnonymous!.bind(fs);let created=0;
 fs.createAnonymous=async(...args)=>{created++;entered();await gate;return create(...args);};
 const storage=await createPrivateSqliteStorage({fs,directory:'/work',signal:controller.signal,maxFiles:1});
 const first=openFuseFile(storage.fs,storage.directory+'/one',{flag:'wx'});await admitted;
 const second=assert.rejects(openFuseFile(storage.fs,storage.directory+'/two',{flag:'wx'}),{code:'EMFILE'});
 release();await(await first).release();await second;assert.equal(created,1);await storage.close();
});

test('closing storage cancels cooperative pending anonymous creation', {timeout:1000},async()=>{
 const {fs,controller}=await fixture();let entered!:()=>void;const admitted=new Promise<void>(resolve=>{entered=resolve;});
 fs.createAnonymous=async(_ino,_mode,options)=>{const signal=options!.signal!;signal.throwIfAborted();entered();return new Promise<never>((_resolve,reject)=>{signal.addEventListener('abort',()=>reject(signal.reason),{once:true});});};
 const storage=await createPrivateSqliteStorage({fs,directory:'/work',signal:controller.signal,maxFiles:1});
 const creation=assert.rejects(openFuseFile(storage.fs,storage.directory+'/one',{flag:'wx'}),{code:'EBADF'});
 await admitted;await storage.close();await creation;
});

test('closing storage drains and retires late noncooperative anonymous acquisitions',async()=>{
 const {fs,controller}=await fixture();let release!:()=>void,entered!:()=>void,forgot=0,closed=0;
 const gate=new Promise<void>(resolve=>{release=resolve;}),admitted=new Promise<void>(resolve=>{entered=resolve;});
 const create=fs.createAnonymous!.bind(fs),forget=fs.forget.bind(fs),close=fs.release.bind(fs);
 fs.createAnonymous=async(ino,mode)=>{const file=await create(ino,mode);entered();await gate;return file;};
 fs.forget=async(...args)=>{forgot++;await forget(...args);};fs.release=async(...args)=>{closed++;await close(...args);};
 const storage=await createPrivateSqliteStorage({fs,directory:'/work',signal:controller.signal,maxFiles:1});
 const creation=assert.rejects(openFuseFile(storage.fs,storage.directory+'/one',{flag:'wx'}),{code:'EBADF'});
 await admitted;const closing=storage.close();release();await closing;await creation;
 assert.equal(closed,1);assert.ok(forgot>=2);await assert.rejects(statFusePath(storage.fs,storage.directory),{code:'EBADF'});
});

for (const operation of ['open', 'write'] as const) test(`private storage rejects unsupported ${operation} guards before effects`, async () => {
 const {fs, controller} = await fixture();
 const storage = await createPrivateSqliteStorage({fs, directory:'/work', signal:controller.signal, maxFiles:1});
 const file = await openFuseFile(storage.fs, storage.directory+'/file', {flag:'wx', access:'readwrite'});
 try {
  const controls = {ancestors:[{parent:storage.fs.root, name:new TextEncoder().encode('missing'), ino:file.ino}]};
  await assert.rejects(operation === 'open' ? storage.fs.open(file.ino, {access:'write', ...controls})
   : storage.fs.write!(file.ino, file.fh, 0n, new Uint8Array([1]), controls), {code:'ENOTSUP'});
  assert.equal((await storage.fs.getattr(file.ino, file.fh)).size, 0n);
 } finally {await file.release(); await storage.close();}
});


test('private getters guard unlinked retained files and refuse fabricated directory revisions', async () => {
 const {fs,controller}=await fixture(), storage=await createPrivateSqliteStorage({fs,directory:'/work',signal:controller.signal,maxFiles:1});
 const file=await openFuseFile(storage.fs,storage.directory+'/db',{flag:'wx',access:'readwrite'});
 const directory=await resolveFusePath(storage.fs,storage.directory);
 try {
  await storage.fs.write!(file.ino,file.fh,0n,new Uint8Array([1,2,3]));
  const expected=(await storage.fs.getattr(file.ino,file.fh)).revision!;
  assert.equal((await storage.fs.getattr(directory.ino)).revision,undefined);
  await assert.rejects(storage.fs.getattr(directory.ino,undefined,{expected}),{code:'ENOTSUP'});
  await assert.rejects(storage.fs.getattr(directory.ino,{} as FuseFileHandle,{expected}),{code:'EBADF'});
  await storage.fs.unlink!(directory.ino,new TextEncoder().encode('db'),{expected});
  assert.equal((await storage.fs.getattr(file.ino,file.fh,{expected})).size,3n);
  await storage.fs.write!(file.ino,file.fh,0n,new Uint8Array([4,5,6]));
  await assert.rejects(storage.fs.getattr(file.ino,file.fh,{expected}),{code:'EAGAIN'});
 } finally {await file.release();await directory.forget();await storage.close();}
});

test('private entry guards accept fresh backend receipts and preserve the original receipt for truncation', async () => {
 const {fs,controller}=await fixture();
 const receipts=new WeakMap<FuseRevision,FuseRevision>();
 const getattr=fs.getattr.bind(fs),setattr=fs.setattr!.bind(fs);
 const original=(revision:FuseRevision)=>receipts.get(revision)??revision;
 fs.getattr=async(ino,fh,options)=>{
  const attr=await getattr(ino,fh,{...options,...(options?.expected!==undefined?{expected:original(options.expected)}:{})});
  if(!attr.revision)return attr;
  const revision={} as FuseRevision;receipts.set(revision,attr.revision);return {...attr,revision};
 };
 const storage=await createPrivateSqliteStorage({fs,directory:'/work',signal:controller.signal,maxFiles:1});
 const file=await openFuseFile(storage.fs,storage.directory+'/db',{flag:'wx',access:'readwrite'});
 const directory=await resolveFusePath(storage.fs,storage.directory),name=new TextEncoder().encode('db');
 try {
  await storage.fs.write!(file.ino,file.fh,0n,new Uint8Array([1,2,3]));
  const expected=(await storage.fs.getattr(file.ino,file.fh)).revision!;
  assert.notEqual((await storage.fs.getattr(file.ino,file.fh)).revision,expected);
  let mutationReceipt:FuseRevision|undefined;
  fs.setattr=(ino,changes,fh,options)=>{
   mutationReceipt=options?.expected;
   return setattr(ino,changes,fh,{...options,...(options?.expected!==undefined?{expected:original(options.expected)}:{})});
  };
  const truncated=await storage.fs.create!(directory.ino,name,{flag:'w',access:'readwrite',expected,entries:[{parent:directory.ino,name,expected}]});
  assert.equal(mutationReceipt,expected);
  assert.equal(truncated.attr.size,0n);
  await storage.fs.release(truncated.ino,truncated.fh);await storage.fs.forget(truncated.ino,1);
  await assert.rejects(storage.fs.getattr(file.ino,file.fh,{expected}),{code:'EAGAIN'});
  const current=(await storage.fs.getattr(file.ino,file.fh)).revision!;
  await storage.fs.unlink!(directory.ino,name,{expected:current});
  assert.equal((await storage.fs.getattr(file.ino,file.fh,{expected:current})).size,0n);
 } finally {await file.release();await directory.forget();await storage.close();}
});


test('private truncation cannot overwrite a change after revision validation', async () => {
 const {fs,controller}=await fixture(),storage=await createPrivateSqliteStorage({fs,directory:'/work',signal:controller.signal,maxFiles:1});
 const file=await openFuseFile(storage.fs,storage.directory+'/db',{flag:'wx',access:'readwrite'});
 const directory=await resolveFusePath(storage.fs,storage.directory);
 try {
  await storage.fs.write!(file.ino,file.fh,0n,new Uint8Array([1,2,3]));
  const expected=(await storage.fs.getattr(file.ino,file.fh)).revision!;
  const open=fs.open.bind(fs);
  fs.open=async(ino,options)=>{
   const fh=await open(ino,options);
   await fs.write!(ino,fh,0n,new Uint8Array([7,8,9]));
   return fh;
  };
  await assert.rejects(storage.fs.create!(directory.ino,new TextEncoder().encode('db'),{flag:'w',access:'readwrite',expected}),{code:'EAGAIN'});
  assert.deepEqual(await storage.fs.read(file.ino,file.fh,0n,3),new Uint8Array([7,8,9]));
 } finally {await file.release();await directory.forget();await storage.close();}
});
