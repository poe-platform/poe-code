import { mkdirFusePath, readFuseDirectory, readFuseFile, renameFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import test from 'node:test';
import assert from 'node:assert/strict';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs';
import {toByteSource} from 'safe-bash-contracts';
import {stagePythonPackage} from './package-download.js';
import {createPythonPackageFileManifestStore} from './manifest-file.js';
import {createPythonSourceSnapshot} from './source-snapshot.js';
import {PythonInstallationRoot} from './installation-root.js';

const context=(memory:ReturnType<typeof createMemoryFuseFileSystem>)=>({fs:memory,cwd:'/',signal:new AbortController().signal,env:{},command:'python',args:[],stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(){}}});
test('stages and authenticates bytes through anonymous FUSE storage before publication',async()=>{
 const memory=createMemoryFuseFileSystem();await mkdirFusePath(memory, '/cache');
 const artifact=await stagePythonPackage(context(memory),'/cache',toByteSource('wheel'),100,undefined,undefined,()=>'/cache/wheel');
 assert.ok(artifact);assert.equal(new TextDecoder().decode(await artifact.read(0,100)),'wheel');
 await artifact.close();assert.equal(new TextDecoder().decode(await readFuseFile(memory, '/cache/wheel')),'wheel');
 assert.deepEqual((await readFuseDirectory(memory, '/cache')).map(entry=>new TextDecoder().decode(entry.name)),['wheel']);
});
test('publishes manifests conditionally through FUSE receipts',async()=>{
 const memory=createMemoryFuseFileSystem(),settings={signal:new AbortController().signal};
 const first=createPythonPackageFileManifestStore({fs:memory,directory:'/manifests'}),second=createPythonPackageFileManifestStore({fs:memory,directory:'/manifests'});
 assert.equal(await first.compareAndSet('scope',undefined,new TextEncoder().encode('[]'),settings),true);
 const old=await first.get('scope',settings),other=await second.get('scope',settings);assert.ok(old);assert.ok(other);
 assert.equal(await second.compareAndSet('scope',other.revision,new TextEncoder().encode('["new"]'),settings),true);
 assert.equal(await first.compareAndSet('scope',old.revision,new TextEncoder().encode('["old"]'),settings),false);
});
test('snapshots retained source entries and retires only its own tree',async()=>{
 const memory=createMemoryFuseFileSystem();await mkdirFusePath(memory, '/source');await mkdirFusePath(memory, '/build');await writeFuseFile(memory, '/source/file', new TextEncoder().encode('source'));
 const snapshot=await createPythonSourceSnapshot('/source','/build',context(memory));
 assert.equal(new TextDecoder().decode(await readFuseFile(memory, snapshot.path+'/file')),'source');await snapshot.dispose();assert.deepEqual(await readFuseDirectory(memory, '/build'),[]);
 const root=new PythonInstallationRoot(context(memory));const path=await root.path();assert.equal((await statFusePath(memory, path)).type,'directory');await root.close();await assert.rejects(statFusePath(memory, path),{code:'ENOENT'});
});

test('cache publication retains its parent and rejects a replaced destination',async()=>{
 for(const replaceTarget of [false,true]){
  const memory=createMemoryFuseFileSystem();await mkdirFusePath(memory, '/cache');await writeFuseFile(memory, '/cache/wheel', new TextEncoder().encode('old'));
  const core=memory,publish=core.publish!;
  core.publish=async(...args)=>{
   if(replaceTarget)await writeFuseFile(memory, '/cache/wheel', new TextEncoder().encode('replacement'));
   else{await renameFusePath(memory, '/cache', '/owned');await mkdirFusePath(memory, '/cache');await writeFuseFile(memory, '/cache/wheel', new TextEncoder().encode('replacement'));}
   return publish(...args);
  };
  const staged=stagePythonPackage(context(memory),'/cache',toByteSource('download'),100,undefined,undefined,()=>'/cache/wheel');
  if(replaceTarget)await assert.rejects(staged,{code:'EAGAIN'});
  else{const artifact=await staged;await artifact.close();assert.equal(new TextDecoder().decode(await readFuseFile(memory, '/owned/wheel')),'download');}
  assert.equal(new TextDecoder().decode(await readFuseFile(memory, '/cache/wheel')),'replacement');
 }
});

test('artifact admission retains both read and retirement failures',async()=>{
 const {openPythonPackageFile}=await import('./package-file.js');
 const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, '/wheel', new Uint8Array([1]));
 const readFailure=new Error('artifact read failed'),closeFailure=new Error('artifact release failed');
 const backing=memory,fs=new Proxy(backing,{get(target,key){
  if(key==='read')return async()=>{throw readFailure;};
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{await target.release(...args);throw closeFailure;};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await assert.rejects(openPythonPackageFile({...context(memory),fs},'/wheel',10),(error:unknown)=>error instanceof AggregateError&&error.errors[0]===readFailure&&error.errors[1]===closeFailure);
});

test('staged authentication reports each read and retirement failure once',async()=>{
 const memory=createMemoryFuseFileSystem(),readFailure=new Error('staged read failed'),closeFailure=new Error('staged release failed');
 let releases=0;
 const fs=new Proxy(memory,{get(target,key){
  if(key==='read')return async()=>{throw readFailure;};
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{await target.release(...args);releases++;throw closeFailure;};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await assert.rejects(stagePythonPackage({...context(memory),fs},'/',toByteSource('wheel'),10),(error:unknown)=>{
  assert.ok(error instanceof AggregateError);
  assert.deepEqual(error.errors,[readFailure,closeFailure]);
  return true;
 });
 assert.equal(releases,1);
});

for(const failure of ['none','mtime','ctime','overread'] as const)test(`non-seekable package admission handles unversioned short reads: ${failure}`,async()=>{
 const {openPythonPackageFile}=await import('./package-file.js');
 const memory=createMemoryFuseFileSystem();await writeFuseFile(memory,'/wheel',new TextEncoder().encode('wheel'));
 const handles=new Set<unknown>();
 let source:unknown,read=false,staged:Parameters<typeof memory.getattr>[0]|undefined;
 const fs=new Proxy(memory,{get(target,key){
  if(key==='fileInfo')return async()=>({seekable:false});
  if(key==='open')return async(...args:Parameters<typeof target.open>)=>{source=await target.open(...args);handles.add(source);return source;};
  if(key==='createAnonymous')return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const entry=await target.createAnonymous!(...args);staged=entry.ino;handles.add(entry.fh);return entry;};
  if(key==='getattr')return async(...args:Parameters<typeof target.getattr>)=>{
   const attr=await target.getattr(...args);
   if(args[1]!==source)return attr;
   const {revision:ignoredRevision,...unversioned}=attr;
   assert.ok(typeof attr.mtimeNs==='bigint'&&typeof attr.ctimeNs==='bigint');
   return {...unversioned,mtimeNs:attr.mtimeNs+(read&&failure==='mtime'?1n:0n),ctimeNs:attr.ctimeNs+(read&&failure==='ctime'?1n:0n)};
  };
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{
   if(args[1]!==source)return target.read(...args);
   const bytes=await target.read(args[0],args[1],args[2],Math.min(args[3],2),args[4]);
   read=true;
   return failure==='overread'?new Uint8Array(args[3]+1):bytes;
  };
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{await target.release(...args);handles.delete(args[1]);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 let artifact:Awaited<ReturnType<typeof openPythonPackageFile>>|undefined;
 try{
  if(failure==='none'){
   artifact=await openPythonPackageFile({...context(memory),fs},'/wheel',10);
   assert.equal(new TextDecoder().decode(await artifact.read(0,10)),'wheel');
  }else await assert.rejects(async()=>{artifact=await openPythonPackageFile({...context(memory),fs},'/wheel',10);},
    {message:failure==='overread'?'Invalid canonical package read':'Canonical Python wheel changed'});
 }finally{await artifact?.close();}
 assert.equal(handles.size,0);
 assert.notEqual(staged,undefined);
 await assert.rejects(memory.getattr(staged!),{code:'EBADF'});
 assert.equal(new TextDecoder().decode(await readFuseFile(memory,'/wheel')),'wheel');
});

for(const failure of ['none','read','release','both','staged-release','abort','abort-release'] as const)test(`non-seekable package staging retires owned handles and preserves failures: ${failure}`,async()=>{
 const {openPythonPackageFile}=await import('./package-file.js');
 const memory=createMemoryFuseFileSystem();await writeFuseFile(memory,'/wheel',new TextEncoder().encode('wheel'));
 const readFailure=new Error('source read failed'),closeFailure=new Error('source release failed'),stagedFailure=new Error('staged release failed');
 const abortReason=new Error('package cancelled');
 const controller=new AbortController();
 const handles=new Set<unknown>();
 let source:unknown,staged:Parameters<typeof memory.getattr>[0]|undefined;
 const fs=new Proxy(memory,{get(target,key){
  if(key==='fileInfo')return async()=>({seekable:false});
  if(key==='open')return async(...args:Parameters<typeof target.open>)=>{source=await target.open(...args);handles.add(source);return source;};
  if(key==='createAnonymous')return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const entry=await target.createAnonymous!(...args);staged=entry.ino;handles.add(entry.fh);return entry;};
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{
   if(args[1]===source){
    if(failure==='read'||failure==='both')throw readFailure;
    if(failure==='abort'||failure==='abort-release')controller.abort(abortReason);
   }
   return target.read(...args);
  };
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{
   await target.release(...args);handles.delete(args[1]);
   if(failure==='staged-release')throw args[1]===source?closeFailure:stagedFailure;
   if(args[1]===source&&(failure==='release'||failure==='both'||failure==='abort-release'))throw closeFailure;
  };
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const pending=openPythonPackageFile({...context(memory),fs,signal:controller.signal},'/wheel',10);
 if(failure==='none'){
  const artifact=await pending;
  assert.equal(handles.size,1);
  assert.equal(new TextDecoder().decode(await artifact.read(0,10)),'wheel');
  await artifact.close();
 }else await assert.rejects(pending,(error:unknown)=>{
  if(failure==='both')return error instanceof AggregateError&&error.errors[0]===readFailure&&error.errors[1]===closeFailure;
  if(failure==='staged-release')return error instanceof AggregateError&&error.errors[0]===closeFailure&&error.errors[1]===stagedFailure;
  if(failure==='abort-release')return error instanceof AggregateError&&error.errors[0]===abortReason&&error.errors[1]===closeFailure;
  return error===(failure==='read'?readFailure:failure==='abort'?abortReason:closeFailure);
 });
 assert.equal(handles.size,0);
 assert.notEqual(staged,undefined);
 await assert.rejects(memory.getattr(staged!),{code:'EBADF'});
 assert.equal(new TextDecoder().decode(await readFuseFile(memory,'/wheel')),'wheel');
});
