import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {createPythonPackageEnvironment} from './provisioning.js';

test('extracted package roots survive manifest publication and retire after invocation',async()=>{
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/work');
 const context={fs:fs,cwd:'/work',signal:new AbortController().signal};
 const environment=createPythonPackageEnvironment(),start=await environment.prepare(context);
 const root=await environment.dispatch('package-root',[start.session],context) as string;
 assert.ok(root.startsWith('/work/.python-install-'));
 assert.equal(await environment.dispatch('package-root',[start.session],context),root);
 await writeFuseFile(fs, root+'/payload', new Uint8Array(131079));
 await environment.dispatch('package-commit',[start.session,[]],context);
 assert.equal((await statFusePath(fs, root+'/payload')).size,131079n);
 await environment.finish(start);
 await assert.rejects(statFusePath(fs, root),{code:'ENOENT'});
 await environment.dispose();
});

test('extracted package root cleanup refuses a substituted directory',async()=>{
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/work');
 const context={fs:fs,cwd:'/work',signal:new AbortController().signal};
 const environment=createPythonPackageEnvironment(),start=await environment.prepare(context);
 const root=await environment.dispatch('package-root',[start.session],context) as string;
 await renameFusePath(fs, root, root+'-original');await mkdirFusePath(fs, root);await writeFuseFile(fs, root+'/keep', new Uint8Array([42]));
 await assert.rejects(Promise.resolve(environment.finish(start)),/identity changed/);
 assert.deepEqual(await readFuseFile(fs, root+'/keep'),new Uint8Array([42]));
 await assert.rejects(environment.dispose(),/identity changed/);
});

test('cancellation after directory acquisition still retires the owned root',async()=>{
 const {PythonInstallationRoot}=await import('./installation-root.js');
 const backend=createMemoryFuseFileSystem();await mkdirFusePath(backend, '/work');
 const controller=new AbortController(),reason=new Error('cancel installation');
 const fs=new Proxy(backend,{get(target,key){
  if(key==='mkdir')return async(...args:Parameters<NonNullable<typeof target.mkdir>>)=>{
   const identity=await target.mkdir!(...args);controller.abort(reason);return identity;
  };
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const root=new PythonInstallationRoot({fs,cwd:'/work',signal:controller.signal});
 await assert.rejects(root.path(),error=>error===reason);
 await root.close();
 assert.deepEqual(await readFuseDirectory(backend, '/work'),[]);
 await assert.rejects(root.path(),/closed/);
});

test('closing during directory acquisition waits for and removes only its owned root',async()=>{
 const {PythonInstallationRoot}=await import('./installation-root.js');
 const backend=createMemoryFuseFileSystem();await mkdirFusePath(backend, '/work');
 let acquired!:()=>void,release!:()=>void;
 const ready=new Promise<void>(resolve=>{acquired=resolve;});
 const gate=new Promise<void>(resolve=>{release=resolve;});
 const fs=new Proxy(backend,{get(target,key){
  if(key==='mkdir')return async(...args:Parameters<NonNullable<typeof target.mkdir>>)=>{
   const identity=await target.mkdir!(...args);acquired();await gate;return identity;
  };
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const root=new PythonInstallationRoot({fs,cwd:'/work',signal:new AbortController().signal});
 const opening=root.path();await ready;
 const closing=root.close();let closed=false;void closing.then(()=>{closed=true;});
 await Promise.resolve();assert.equal(closed,false);
 release();const path=await opening;await closing;
 await assert.rejects(statFusePath(backend, path),{code:'ENOENT'});
});

for(const retirement of [false,true])test(`root acquisition preserves ownership across awaits; retire=${retirement}`,async()=>{
 const backend=createMemoryFuseFileSystem();await mkdirFusePath(backend, '/cache');
 let entered!:()=>void,release!:()=>void;
 const ready=new Promise<void>(resolve=>{entered=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
 const fs=new Proxy(backend,{get(target,key){
  if(key==='mkdir')return async(...args:Parameters<NonNullable<typeof target.mkdir>>)=>{const entry=await target.mkdir!(...args);entered();await gate;return entry;};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const context={fs,cwd:'/',signal:new AbortController().signal};
 const environment=createPythonPackageEnvironment({cacheDirectory:'/cache'}),start=await environment.prepare(context);
 const open=()=>environment.dispatch('package-root',[start.session],context);
 const first=open();await ready;
 if(retirement){
  const finishing=environment.finish(start),rejected=assert.rejects(first,/session is closed/);
  release();await finishing;await rejected;
 }else{
  const second=open();release();assert.equal(await first,await second);await environment.finish(start);
 }
 await environment.dispose();assert.deepEqual(await readFuseDirectory(backend, '/cache'),[]);
});

test('parallel package index acquisition admits a single index without path capability probes',async()=>{
 const backend=createMemoryFuseFileSystem(),context={fs:backend,cwd:'/',signal:new AbortController().signal};
 const environment=createPythonPackageEnvironment(),start=await environment.prepare(context);
 try{
  const first=environment.dispatch('package-index',[start.session,'start'],context);
  await assert.rejects(environment.dispatch('package-index',[start.session,'start'],context),/already open/);await first;
 }finally{await environment.finish(start);await environment.dispose();}
});
