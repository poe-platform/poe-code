import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {createPythonPackageEnvironment} from './provisioning.js';

test('native wheel indexes spill to caller storage and preserve duplicate names and reversed stable header ordering',async()=>{
 const fs=createMemoryFuseFileSystem(),signal=new AbortController().signal;
 const environment=createPythonPackageEnvironment(),context={fs:fs,cwd:'/',signal};
 const start=await environment.prepare(context);
 const call=(operation:string,...args:unknown[])=>environment.dispatch('package-index',[start.session,operation,...args],context);
 try{
  await call('start');
  for(let i=0;i<130;i++)await call('append',i===129?'file-0':'file-'+i,String(i%65),JSON.stringify({ordinal:i}));
  assert.deepEqual(await readFuseDirectory(fs, '/'),[],'scratch remains anonymous during use');
  await call('seal','100');
  assert.deepEqual(JSON.parse(await call('get',0,0) as string),['{"ordinal":0}','0']);
  assert.deepEqual(JSON.parse(await call('get',65,0) as string),['{"ordinal":65}','1']);
  assert.deepEqual(JSON.parse(await call('name','file-0',0) as string),['{"ordinal":129}','100']);
  assert.equal(JSON.parse(await call('name','missing',0) as string),null);
  await assert.rejects(call('append','late','1','{}'),/sealed/);
  await call('close');
  assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
 }finally{await environment.finish(start);await environment.dispose();}
});

for(const retire of ['finish','abort','dispose'])test('native wheel index retires caller scratch on '+retire,async()=>{
 const fs=createMemoryFuseFileSystem(),controller=new AbortController();
 const environment=createPythonPackageEnvironment(),context={fs:fs,cwd:'/',signal:controller.signal};
 const start=await environment.prepare(context);
 await environment.dispatch('package-index',[start.session,'start'],context);
 await environment.dispatch('package-index',[start.session,'append','name','0','payload'],context);
 if(retire==='finish')await environment.finish(start);
 if(retire==='abort')controller.abort(new Error('cancelled'));
 await environment.dispose();
 assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});

test('native wheel index response chunks preserve large metadata and reject weak scratch capabilities',async()=>{
 const fs=createMemoryFuseFileSystem(),signal=new AbortController().signal,environment=createPythonPackageEnvironment();
 const context={fs:fs,cwd:'/',signal},start=await environment.prepare(context);
 const call=(operation:string,...args:unknown[])=>environment.dispatch('package-index',[start.session,operation,...args],context);
 try{
  await call('start');
  const payload=JSON.stringify({comment:'\\\u0000😀'.repeat(20000)});
  await call('append','large','0',payload);await call('seal','1');
  let output='';
  for(let offset=0;;){const chunk=await call('get',0,offset) as string;assert.ok(chunk.length<=8192);output+=chunk;offset+=chunk.length;if(chunk.length<8192)break;}
  assert.deepEqual(JSON.parse(output),[payload,'1']);
 }finally{await environment.finish(start);await environment.dispose();}
 assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
 const weak=new Proxy(fs,{get(target,key){if(key==='createAnonymous')return undefined;const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
 const other=createPythonPackageEnvironment(),weakContext={...context,fs:weak},next=await other.prepare(weakContext);
 try{await other.dispatch('package-index',[next.session,'start'],weakContext);await assert.rejects(other.dispatch('package-index',[next.session,'append','name','0','payload'],weakContext),/anonymous|scratch|ENOTSUP/);}
 finally{await other.finish(next);await other.dispose();}
 assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});

test('native wheel scratch uses the explicitly selected cache filesystem location',async()=>{
 const backing=createMemoryFuseFileSystem(),signal=new AbortController().signal;
 await mkdirFusePath(backing, '/cache');await mkdirFusePath(backing, '/readonly');
 const fs=new Proxy(backing,{get(target,key){if(key==='createAnonymous')return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const name=await target.getpath!(args[0]);assert.equal(new TextDecoder().decode(name.bytes()),'/cache','scratch must use caller-selected writable storage');return target.createAnonymous!(...args);};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
 const environment=createPythonPackageEnvironment({cacheDirectory:'/cache'}),context={fs,cwd:'/readonly',signal};
 const start=await environment.prepare(context);
 try{
  await environment.dispatch('package-index',[start.session,'start'],context);
  await environment.dispatch('package-index',[start.session,'append','name','0','payload'],context);
 }finally{await environment.finish(start);await environment.dispose();}
 assert.deepEqual(await readFuseDirectory(backing, '/cache'),[]);
});

for(const mode of ['failure','cancel'])test('native wheel index drains scratch after '+mode+' during writes',async()=>{
 const backing=createMemoryFuseFileSystem(),controller=new AbortController(),failure=new Error('index storage interrupted');
 let interrupt=false;
 const fs=new Proxy(backing,{get(target,key){if(key==='write')return async(...args:Parameters<NonNullable<typeof target.write>>)=>{if(interrupt){if(mode==='cancel')controller.abort(failure);throw failure;}return target.write!(...args);};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
 const environment=createPythonPackageEnvironment(),context={fs,cwd:'/',signal:controller.signal},start=await environment.prepare(context);
 const call=(operation:string,...args:unknown[])=>environment.dispatch('package-index',[start.session,operation,...args],context);
 await call('start');
 for(let i=0;i<130;i++)await call('append','name-'+i,'0','payload');
 interrupt=true;
 await assert.rejects(call('seal','1'),error=>error===failure);
 if(mode==='failure')await assert.rejects(call('get',0,0),error=>error===failure);
 await environment.finish(start);await environment.dispose();
 assert.deepEqual(await readFuseDirectory(backing, '/'),[]);
});

 test('native wheel indexes coalesce small scratch writes',async()=>{
 const backing=createMemoryFuseFileSystem(),signal=new AbortController().signal;
 let writes=0;
 const fs=new Proxy(backing,{get(target,key){if(key==='write')return async(...args:Parameters<NonNullable<typeof target.write>>)=>{writes++;return target.write!(...args);};const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
 const environment=createPythonPackageEnvironment(),context={fs,cwd:'/',signal},start=await environment.prepare(context);
 const call=(operation:string,...args:unknown[])=>environment.dispatch('package-index',[start.session,operation,...args],context);
 try{
  await call('start');
  for(let i=0;i<130;i++)await call('append','file-'+i,String(i),'{}');
  await call('seal','200');
  assert.ok(writes>0&&writes<200,'scratch writes: '+writes);
 }finally{await environment.finish(start);await environment.dispose();}
 assert.deepEqual(await readFuseDirectory(backing, '/'),[]);
});
