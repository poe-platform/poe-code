import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {registerYieldCheckpoint} from 'safe-bash-contracts/yield';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {createPythonPackageEnvironment} from './provisioning.js';

async function fixture() {
 const backing=createMemoryFuseFileSystem();
 const bytes=new Uint8Array(1024*1024+7).map((_,index)=>index%251);
 await writeFuseFile(backing, '/wheel.whl', bytes);
 let closes=0,reads=0,opens=0;
 const fs=new Proxy(backing,{get(target,key){
  if(key==='open')return async(...args:Parameters<typeof target.open>)=>{opens++;return target.open(...args);};
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{assert.ok(args[3]<=65536);reads++;return target.read(...args);};
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{closes++;await target.release(...args);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const environment=createPythonPackageEnvironment({cache:{async get(){return assert.fail('canonical artifact cache read');},async set(){assert.fail('canonical artifact cache write');}}});
 const controller=new AbortController();
 const context={fs,cwd:'/',signal:controller.signal};
 const start=await environment.prepare(context);
 return {fs,backing,bytes,environment,controller,context,start,count:()=>({closes,reads,opens})};
}

test('canonical wheels authenticate and replay bounded retained reads without caching full bytes',async()=>{
 const f=await fixture();
 try {
  const opened=await f.environment.dispatch('package-open',[f.start.session,'file:///wheel.whl'],f.context) as {key:string;size:number};
  assert.equal(opened.size,f.bytes.length);assert.ok(f.count().reads>16);
  assert.deepEqual(await f.environment.dispatch('package-read',[f.start.session,opened.key,65530,32],f.context),Array.from(f.bytes.subarray(65530,65562)));
  await f.environment.dispatch('package-close',[f.start.session,opened.key],f.context);
  await f.environment.finish(f.start);assert.equal(f.count().closes,1);
 }finally{await f.environment.dispose();}
});

for(const retire of ['finish','abort','dispose'] as const)test(`canonical wheel handle retires exactly once on ${retire}`,async()=>{
 const f=await fixture();
 await f.environment.dispatch('package-open',[f.start.session,'file:///wheel.whl'],f.context);
 if(retire==='finish')await f.environment.finish(f.start);
 if(retire==='abort')f.controller.abort(new Error('cancelled'));
 await f.environment.dispose();assert.equal(f.count().closes,1);
});

test('canonical replay refuses changed content after authentication',async()=>{
 const f=await fixture();
 try {
  const opened=await f.environment.dispatch('package-open',[f.start.session,'file:///wheel.whl'],f.context) as {key:string};
  await writeFuseFile(f.backing, '/wheel.whl', new Uint8Array(f.bytes.length));
  await assert.rejects(f.environment.dispatch('package-read',[f.start.session,opened.key,0,32],f.context),/changed/);
 }finally{await f.environment.finish(f.start);await f.environment.dispose();}
 assert.equal(f.count().closes,1);
});

test('failed canonical integrity closes the retained artifact and leaves the session reusable',async()=>{
 const f=await fixture();
 try {
  await assert.rejects(f.environment.dispatch('package-open',[f.start.session,'file:///wheel.whl','0'.repeat(64)],f.context),/integrity mismatch/);
  assert.equal(f.count().closes,1);
  await f.environment.dispatch('package-open',[f.start.session,'file:///wheel.whl'],f.context);
 }finally{await f.environment.finish(f.start);await f.environment.dispose();}
 assert.equal(f.count().closes,2);
});

test('a handle acquired after cancellation is closed before opening settles',async()=>{
 const f=await fixture();
 let entered!:()=>void,unblock!:()=>void;
 const enteredPromise=new Promise<void>(resolve=>{entered=resolve;});
 const gate=new Promise<void>(resolve=>{unblock=resolve;});
 const fs=new Proxy(f.fs,{get(target,key){
  if(key==='open')return async(...args:Parameters<typeof target.open>)=>{const handle=await target.open(...args);entered();await gate;return handle;};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await f.environment.finish(f.start);
 const context={...f.context,fs};const start=await f.environment.prepare(context);
 const reason=new Error('cancel delayed open');
 const pending=f.environment.dispatch('package-open',[start.session,'file:///wheel.whl'],context);
 await enteredPromise;f.controller.abort(reason);unblock();
 await assert.rejects(pending,error=>error===reason);
 await f.environment.dispose();assert.equal(f.count().closes,1);
});

test('close errors remain observable through finish and environment disposal',async()=>{
 const f=await fixture();const failure=new Error('close failed');
 const fs=new Proxy(f.fs,{get(target,key){
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{await target.release(...args);throw failure;};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await f.environment.finish(f.start);
 const context={...f.context,fs};const start=await f.environment.prepare(context);
 await f.environment.dispatch('package-open',[start.session,'file:///wheel.whl'],context);
 await assert.rejects(Promise.resolve(f.environment.finish(start)),error=>error===failure);
 await assert.rejects(f.environment.dispose(),error=>error===failure);
 assert.equal(f.count().closes,1);
});

test('opening another canonical artifact retires the preceding retained handle',async()=>{
 const f=await fixture();
 try {
  await f.environment.dispatch('package-open',[f.start.session,'file:///wheel.whl'],f.context);
  await f.environment.dispatch('package-open',[f.start.session,'file:///wheel.whl'],f.context);
  assert.equal(f.count().closes,1);
 }finally{await f.environment.finish(f.start);await f.environment.dispose();}
 assert.equal(f.count().closes,2);
});


test('canonical hashing observes the caller checkpoint and releases its handle on cancellation',async()=>{
 const f=await fixture();const reason=new Error('cancel authentication');
 await f.environment.finish(f.start);
 registerYieldCheckpoint(f.context.signal,()=>{f.controller.abort(reason);});
 const start=await f.environment.prepare(f.context);
 await assert.rejects(f.environment.dispatch('package-open',[start.session,'file:///wheel.whl'],f.context),error=>error===reason);
 await f.environment.dispose();assert.equal(f.count().closes,1);assert.ok(f.count().reads<17);
});

test('finish after cancellation waits for the already retiring canonical handle',async()=>{
 const f=await fixture();
 let release!:()=>void,entered!:()=>void;
 const gate=new Promise<void>(resolve=>{release=resolve;}),begun=new Promise<void>(resolve=>{entered=resolve;});
 const fs=new Proxy(f.fs,{get(target,key){
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{entered();await gate;await target.release(...args);};
  return Reflect.get(target,key);
 }});
 const context={...f.context,fs};
 await f.environment.finish(f.start);
 const start=await f.environment.prepare(context);
 await f.environment.dispatch('package-open',[start.session,'file:///wheel.whl'],context);
 f.controller.abort(new Error('cancelled'));
 await begun;
 let finished=false;
 const finishing=Promise.resolve(f.environment.finish(start)).then(()=>{finished=true;});
 await new Promise<void>(resolve=>queueMicrotask(resolve));
 const premature=finished;
 release();await finishing;await f.environment.dispose();
 assert.equal(premature,false);
 assert.equal(f.count().closes,1);
});

for(const retire of ['commit','finish','abort','dispose'] as const)test(`leased wheel sources survive other downloads and retire exactly once on ${retire}`,async()=>{
 const f=await fixture();
 try {
  const opened=await f.environment.dispatch('package-open',[f.start.session,'file:///wheel.whl'],f.context) as {key:string};
  const retained=await f.environment.dispatch('package-retain',[f.start.session,opened.key],f.context) as {token:string;key:string};
  assert.equal(retained.key,opened.key);
  await f.environment.dispatch('package-close',[f.start.session,opened.key],f.context);
  await f.environment.dispatch('package-open',[f.start.session,'file:///wheel.whl'],f.context);
  assert.equal(f.count().closes,f.count().opens-2);
  assert.deepEqual(await f.environment.dispatch('package-read-retained',[f.start.session,retained.token,65530,32],f.context),Array.from(f.bytes.subarray(65530,65562)));
  if(retire==='commit')await f.environment.dispatch('package-commit',[f.start.session,[]],f.context);
  if(retire==='finish')await f.environment.finish(f.start);
  if(retire==='abort')f.controller.abort(new Error('cancelled'));
 }finally{await f.environment.dispose();}
 assert.equal(f.count().closes,f.count().opens);
});

test('retained wheel reads reject changed content and close every source after one close fails',async()=>{
 const f=await fixture(),failure=new Error('retained close failed');
 await f.environment.finish(f.start);
 let sequence=0,failedIndex=0;const handles=new Map<unknown,number>();
 const fs=new Proxy(f.fs,{get(target,key){
  if(key==='open')return async(...args:Parameters<typeof target.open>)=>{const handle=await target.open(...args);handles.set(handle,++sequence);return handle;};
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{await target.release(...args);if(handles.get(args[1])===failedIndex)throw failure;};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const context={...f.context,fs},start=await f.environment.prepare(context);
 const opened=await f.environment.dispatch('package-open',[start.session,'file:///wheel.whl'],context) as {key:string};
 const receipt=await f.environment.dispatch('package-retain',[start.session,opened.key],context) as {token:string;url:string};
 failedIndex=sequence;
 await f.environment.dispatch('package-open',[start.session,'file:///wheel.whl'],context);
 await writeFuseFile(f.backing, decodeURIComponent(new URL(receipt.url).pathname), new Uint8Array(f.bytes.length));
 await assert.rejects(f.environment.dispatch('package-read-retained',[start.session,receipt.token,0,1],context),/changed/);
 await assert.rejects(Promise.resolve(f.environment.finish(start)),error=>error===failure);
 await assert.rejects(f.environment.dispose(),error=>error===failure);
 assert.equal(f.count().closes,f.count().opens);
});

for(const configured of [false,true])for(const outcome of ['success','integrity','limit','body','abort'] as const)test(`canonical FUSE reads retire on ${outcome}; configured=${configured}`,async()=>{
 const backing=createMemoryFuseFileSystem(),controller=new AbortController();
 const source='/remote/wheel.whl',reason=new Error('source aborted');
 await mkdirFusePath(backing, '/remote');
 if(configured)await mkdirFusePath(backing, '/scratch');
 const bytes=new Uint8Array(3*65536);for(let index=0;index<3;index++)bytes.fill(index+1,index*65536,(index+1)*65536);await writeFuseFile(backing, source, bytes);
 let pulled=0,retired=0;
 const fs=new Proxy(backing,{get(target,key){
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{
   assert.ok(args[3]<=65536);if(++pulled===2){if(outcome==='body')throw new Error('source failed');if(outcome==='abort')controller.abort(reason);}
   return target.read(...args);
  };
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{retired++;await target.release(...args);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const environment=createPythonPackageEnvironment({noCache:true,...configured?{cacheDirectory:'/scratch'}:{},...outcome==='limit'?{maxDownloadBytes:70000}:{}});
 const context={fs,cwd:'/',signal:controller.signal},start=await environment.prepare(context);
 try{
  const opening=environment.dispatch('package-open',[start.session,'file://'+source,outcome==='integrity'?'0'.repeat(64):undefined],context);
  if(outcome==='success'){
   const opened=await opening as {key:string;size:number};assert.equal(opened.size,3*65536);
   assert.deepEqual(await environment.dispatch('package-read',[start.session,opened.key,65534,4],context),[1,1,2,2]);
  }else if(outcome==='abort')await assert.rejects(opening,error=>error===reason);
  else await assert.rejects(opening,outcome==='integrity'?/integrity/:outcome==='limit'?/maxDownloadBytes/:/source failed/);
 }finally{await environment.finish(start);await environment.dispose();}
 assert.equal(retired,1);
 assert.deepEqual((await readFuseDirectory(backing, '/')).map(entry=>new TextDecoder().decode(entry.name)),configured?['remote','scratch']:['remote']);
});
