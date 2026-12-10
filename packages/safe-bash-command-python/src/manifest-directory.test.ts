import { FsError, mkdirFusePath, readFuseDirectory, statFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem,createMountFuseFileSystem} from '@poe-code/safe-fs/core';
import {createPythonPackageEnvironment} from './provisioning.js';
import {MockS3Client,createS3FuseFileSystem} from '@poe-code/safe-fs/fs/s3';
import {pythonPackageRuntimeKey} from './cache.js';


const filename=pythonPackageRuntimeKey+'-environment';
test('configured manifests require atomic publication even when anonymous storage is available',async()=>{
 const backing=createMemoryFuseFileSystem(),cache=createMemoryFuseFileSystem(),core=cache;
 const weak={...core,
  async lookup(...args:Parameters<typeof core.lookup>){const entry=await core.lookup(...args);return {...entry,attr:{...entry.attr,atomicPublication:false}};},
  async getattr(...args:Parameters<typeof core.getattr>){return {...await core.getattr(...args),atomicPublication:false};},
  async publish(){throw new FsError('ENOTSUP');},
 };
 const fs=createMountFuseFileSystem([{path:'/',core:backing,readOnly:false},{path:'/cache',core:weak,readOnly:false}]);
 const context={fs,cwd:'/',signal:new AbortController().signal},environment=createPythonPackageEnvironment({cacheDirectory:'/cache'});
 const first=await environment.prepare(context);
 try{
  await environment.dispatch('package-commit',[first.session,['fixture==1']],context);
  const restored=await environment.prepare(context);
  try{assert.deepEqual(restored.restore,['fixture==1']);}finally{await environment.finish(restored);}
  await assert.rejects(statFusePath(cache, '/'+pythonPackageRuntimeKey+'/'+filename),{code:'ENOENT'});
  assert.ok((await readFuseDirectory(backing, '/.python-packages/manifests')).length>0);
 }finally{await environment.finish(first);await environment.dispose();}
});
test('configured manifests preserve the legacy file and restore without whole-file IO',async()=>{
 const backing=createMemoryFuseFileSystem(),directory='/cache/'+pythonPackageRuntimeKey;
 await mkdirFusePath(backing, directory, {recursive:true});
 await writeFuseFile(backing, directory+'/'+filename, new TextEncoder().encode(JSON.stringify(['old==1'])));
 const fs=backing;
 const context={fs,cwd:'/',signal:new AbortController().signal,recordTransport:'host' as const};
 const env=createPythonPackageEnvironment({cacheDirectory:'/cache'}),first=await env.prepare(context);
 const row=['fixture','x'.repeat(20000),'',[],[],null];
 try{
  assert.deepEqual(first.restore,['old==1']);assert.equal(first.legacy,true);
  await env.dispatch('package-commit',[first.session,{version:3,installed:['fixture==2'],records:[row]}],context);
 }finally{await env.finish(first);await env.dispose();}
 assert.deepEqual((await readFuseDirectory(backing, directory)).map(entry=>new TextDecoder().decode(entry.name)),[filename]);
 const restored=createPythonPackageEnvironment({cacheDirectory:'/cache'}),next=await restored.prepare(context);
 try{
  assert.deepEqual(next.restore,['fixture==2']);assert.equal(next.recordCount,1);let text='';
  for(;;){const part=await restored.dispatch('package-record-read',[next.session,0,text.length],context) as string;if(!part)break;text+=part;}
  assert.deepEqual(JSON.parse(text),row);
 }finally{await restored.finish(next);await restored.dispose();}
 assert.deepEqual((await readFuseDirectory(backing, directory)).map(entry=>new TextDecoder().decode(entry.name)),[filename]);
});

test('configured manifest sessions retain their filesystem and detect competing publication',async()=>{
 const firstFs=createMemoryFuseFileSystem(),secondFs=createMemoryFuseFileSystem(),signal=new AbortController().signal;
 const env=createPythonPackageEnvironment({cacheDirectory:'cache'}),other=createPythonPackageEnvironment({cacheDirectory:'cache'});
 const one={fs:firstFs,cwd:'/one',signal},two={fs:secondFs,cwd:'/two',signal};
 const a=await env.prepare(one),b=await env.prepare(two),stale=await other.prepare(one);
 try{
  await env.dispatch('package-commit',[a.session,['one==1']],one);
  await env.dispatch('package-commit',[b.session,['two==2']],two);
  await assert.rejects(other.dispatch('package-commit',[stale.session,['stale==1']],one),{code:'EPACKAGECONFLICT'});
  for(const [context,expected] of [[one,['one==1']],[two,['two==2']]] as const){
   const restored=await env.prepare(context);try{assert.deepEqual(restored.restore,expected);}finally{await env.finish(restored);}
  }
 }finally{await env.finish(a);await env.finish(b);await other.finish(stale);await env.dispose();await other.dispose();}
});

for(const legacy of [false,true])test(`weak S3 caches publish manifests in durable caller storage; legacy=${legacy}`,async()=>{
 const backing=createMemoryFuseFileSystem(),remote=createS3FuseFileSystem({bucket:'cache',transport:new MockS3Client({buckets:['cache']})});
 const fs=createMountFuseFileSystem([{path:'/',core:backing,readOnly:false},{path:'/cache',core:remote,readOnly:false}]),context={fs,cwd:'/',signal:new AbortController().signal,recordTransport:'host' as const};
 if(legacy)await mkdirFusePath(remote, '/'+pythonPackageRuntimeKey, {recursive:true});
 if(legacy)await writeFuseFile(remote, '/'+pythonPackageRuntimeKey+'/'+filename, new TextEncoder().encode('["legacy==1"]'));
 const env=createPythonPackageEnvironment({cacheDirectory:'/cache'}),first=await env.prepare(context);
 try{
  assert.deepEqual(first.restore,legacy?['legacy==1']:[]);
  await env.dispatch('package-commit',[first.session,{version:3,installed:['fixture==2'],records:[]}],context);
 }finally{await env.finish(first);await env.dispose();}
 const restored=createPythonPackageEnvironment({cacheDirectory:'/cache'}),competing=createPythonPackageEnvironment({cacheDirectory:'/cache'});
 const next=await restored.prepare(context),stale=await competing.prepare(context);
 try{
  assert.deepEqual(next.restore,['fixture==2']);
  await restored.dispatch('package-commit',[next.session,['fixture==3']],context);
  await assert.rejects(competing.dispatch('package-commit',[stale.session,['stale==1']],context),{code:'EPACKAGECONFLICT'});
 }finally{await restored.finish(next);await competing.finish(stale);await restored.dispose();await competing.dispose();}
});
