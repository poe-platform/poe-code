import { mkdirFusePath, readFuseDirectory, readFuseFile, removeFusePath, rmdirFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {publishPythonBuildWheel} from './build-wheel.js';
import {createPythonPackageEnvironment} from './provisioning.js';

const filename='fixture-1.0-py3-none-any.whl';
for(const capability of ['mkdir','publish'] as const)test(`wheel publication rejects missing ${capability} before mutation`,async()=>{
 const {backing,context,handles}=await fixture();
 const fs={...context.fs};delete fs[capability];
 await assert.rejects(publishPythonBuildWheel('/build/'+filename,'/wheels',200000,{...context,fs}),{code:'ENOTSUP'});
 assert.deepEqual(await readFuseDirectory(backing, '/wheels'),[]);
 assert.deepEqual(handles(),[0,0]);
});
async function fixture(){
 const backing=createMemoryFuseFileSystem();
 await mkdirFusePath(backing, '/build');await mkdirFusePath(backing, '/wheels');
 await writeFuseFile(backing, '/build/'+filename, new Uint8Array(131079).fill(42));
 let reads=0,closes=0;
 const fs=new Proxy(backing,{get(target,key){
  if(key==='open')return async(...args:Parameters<typeof target.open>)=>{reads++;return target.open(...args);};
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{assert.ok(args[3]<=65536);return target.read(...args);};
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{closes++;await target.release(...args);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 return {backing,context:{fs,cwd:'/',signal:new AbortController().signal},handles:()=>[reads,closes]};
}
test('published wheel survives build deletion and opens offline with integrity',async()=>{
 const {backing,context,handles}=await fixture();
 const wheel=await publishPythonBuildWheel('/build/'+filename,'/wheels',200000,context);
 assert.ok(wheel.url.endsWith('/'+filename));assert.equal(wheel.size,131079);
 await removeFusePath(backing, '/build/'+filename);
 const environment=createPythonPackageEnvironment({offline:true});
 const start=await environment.prepare(context);
 try{
  const opened=await environment.dispatch('package-open',[start.session,wheel.url,wheel.digest],context) as {key:string;size:number};
  assert.equal(opened.key,wheel.digest);assert.equal(opened.size,wheel.size);
  assert.deepEqual(await environment.dispatch('package-read',[start.session,opened.key,131072,7],context),Array(7).fill(42));
 }finally{await environment.finish(start);await environment.dispose();}
 assert.equal(handles()[0],handles()[1]);
});
test('different bytes with the same wheel filename retain both published artifacts',async()=>{
 const {backing,context}=await fixture();
 const first=await publishPythonBuildWheel('/build/'+filename,'/wheels',200000,context);
 await writeFuseFile(backing, '/build/'+filename, Uint8Array.of(9));
 const second=await publishPythonBuildWheel('/build/'+filename,'/wheels',200000,context);
 assert.notEqual(first.url,second.url);
 assert.equal((await readFuseFile(backing, decodeURIComponent(new URL(first.url).pathname))).length,first.size);
 assert.deepEqual(await readFuseFile(backing, decodeURIComponent(new URL(second.url).pathname)),Uint8Array.of(9));
});
test('publication rejects oversized input before creating destination entries',async()=>{
 const {backing,context,handles}=await fixture();
 await assert.rejects(publishPythonBuildWheel('/build/'+filename,'/wheels',3,context),/maxDownloadBytes/);
 assert.deepEqual(await readFuseDirectory(backing, '/wheels'),[]);assert.equal(handles()[0],handles()[1]);
});

test('publishing identical bytes twice returns the same durable URL',async()=>{
 const {context}=await fixture();
 assert.deepEqual(await publishPythonBuildWheel('/build/'+filename,'/wheels',200000,context),await publishPythonBuildWheel('/build/'+filename,'/wheels',200000,context));
});
test('cancellation during staging closes retained readers and removes staging',async()=>{
 const {backing,context,handles}=await fixture();
 const controller=new AbortController();
 const fs=new Proxy(context.fs,{get(target,key){
  if(key==='publish')return async(...args:Parameters<NonNullable<typeof target.publish>>)=>target.publish!(args[0],args[1],(async function*(){for await(const chunk of args[2]){controller.abort(new Error('stop publication'));yield chunk;}})(),args[3]);
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await assert.rejects(publishPythonBuildWheel('/build/'+filename,'/wheels',200000,{...context,fs,signal:controller.signal}),/stop publication/);
 for(const entry of await readFuseDirectory(backing, '/wheels'))assert.deepEqual(await readFuseDirectory(backing, '/wheels/'+new TextDecoder().decode(entry.name)),[]);
 assert.equal(handles()[0],handles()[1]);
});
test('publication rejects a substituted digest directory symlink',async()=>{
 const {backing,context}=await fixture();
 const first=await publishPythonBuildWheel('/build/'+filename,'/wheels',200000,context);
 const path='/wheels/'+first.digest;
 await removeFusePath(backing, path+'/'+filename);await rmdirFusePath(backing, path);
 await mkdirFusePath(backing, '/outside');await symlinkFusePath(backing, '/outside', path);
 await assert.rejects(publishPythonBuildWheel('/build/'+filename,'/wheels',200000,context));
 assert.deepEqual(await readFuseDirectory(backing, '/outside'),[]);
});

test('cancellation drains an admitted source read before closing its handle',async()=>{
 const {backing,context,handles}=await fixture();
 const controller=new AbortController();let release!:()=>void,entered!:()=>void,reads=0;
 const gate=new Promise<void>(resolve=>{release=resolve;}),active=new Promise<void>(resolve=>{entered=resolve;});
 const fs=new Proxy(context.fs,{get(target,key){
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{if(++reads===4){entered();await gate;}return target.read(...args);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 let settled=false;
 const publication=publishPythonBuildWheel('/build/'+filename,'/wheels',200000,{...context,fs,signal:controller.signal}).finally(()=>{settled=true;});
 const rejection=assert.rejects(publication,/stop read/);
 await active;controller.abort(new Error('stop read'));
 await new Promise(resolve=>setTimeout(resolve,0));
 assert.equal(settled,false);assert.equal(handles()[1],0);
 release();await rejection;assert.equal(handles()[0],handles()[1]);
 for(const entry of await readFuseDirectory(backing, '/wheels'))assert.deepEqual(await readFuseDirectory(backing, '/wheels/'+new TextDecoder().decode(entry.name)),[]);
});
