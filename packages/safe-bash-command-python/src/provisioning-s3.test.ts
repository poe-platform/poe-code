import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem,createMountFuseFileSystem,resolveFusePath,writeFuseFile} from '@poe-code/safe-fs/core';
import type {FuseFileHandle} from '@poe-code/safe-fs/core';
import {MockS3Client,createS3FuseFileSystem} from '@poe-code/safe-fs/fs/s3';
import {createPythonPackageEnvironment} from './provisioning.js';

for(const weakCache of [false,true])test('canonical S3 wheel streams into caller storage and retains durable installation bytes; weakCache='+weakCache,async()=>{
 const client=new MockS3Client({buckets:['packages']});
 const bytes=new Uint8Array(131079).map((_,index)=>index%251);
 await client.putObject({Bucket:'packages',Key:'fixture.whl',Body:bytes});
 let streams=0;
 const transport=new Proxy(client,{get(target,key){
  if(key==='getObject')return ()=>assert.fail('whole S3 object must not be buffered');
  if(key==='getObjectStream')return (...args:Parameters<typeof target.getObjectStream>)=>{streams++;return target.getObjectStream(...args);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const remote=createS3FuseFileSystem({bucket:'packages',transport});
 const root=createMemoryFuseFileSystem();
 const fs=createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:'/packages',core:remote,readOnly:false},...weakCache?[{path:'/cache',core:createS3FuseFileSystem({bucket:'cache',transport:new MockS3Client({buckets:['cache']})}),readOnly:false}]:[]]);
 const environment=createPythonPackageEnvironment({noCache:true,...weakCache?{cacheDirectory:'/cache'}:{}});
 const context={fs,cwd:'/',signal:new AbortController().signal},start=await environment.prepare(context);
 try{
  const opened=await environment.dispatch('package-open',[start.session,'file:///packages/fixture.whl'],context) as {key:string;size:number};
  assert.equal(opened.size,bytes.length);assert.equal(streams,1);
  await client.deleteObject({Bucket:'packages',Key:'fixture.whl'});
  assert.deepEqual(await environment.dispatch('package-read',[start.session,opened.key,65530,16],context),Array.from(bytes.subarray(65530,65546)));
  const retained=await environment.dispatch('package-retain',[start.session,opened.key],context) as {token:string;url:string};
  await environment.dispatch('package-close',[start.session,opened.key],context);
  assert.deepEqual(await environment.dispatch('package-read-retained',[start.session,retained.token,bytes.length-7,7],context),Array.from(bytes.subarray(-7)));
  assert.equal(streams,1,'retention must reuse the staged snapshot');
  await environment.finish(start);
  const restored=await environment.prepare(context);
  try{
   const replay=await environment.dispatch('package-open',[restored.session,retained.url,opened.key],context) as {key:string;size:number};
   assert.equal(replay.size,bytes.length);
   assert.deepEqual(await environment.dispatch('package-read',[restored.session,replay.key,bytes.length-7,7],context),Array.from(bytes.subarray(-7)));
  }finally{await environment.finish(restored);}
  assert.ok(retained.url.startsWith('file:///.python-packages/installed/'));
 }finally{await environment.finish(start);await environment.dispose();}
 assert.deepEqual((await readFuseDirectory(root, '/')).map(entry=>new TextDecoder().decode(entry.name)),['.python-packages']);
});

for(const cached of [false,true])for(const corrupt of [false,true])test(`S3 package sources use invocation staging when the configured cache cannot retain files; cached=${cached}; corrupt=${corrupt}`,async()=>{
 const client=new MockS3Client({buckets:['packages']});
 const bytes=new Uint8Array(131079).fill(42);
 await client.putObject({Bucket:'packages',Key:'fixture.whl',Body:bytes});
 let forbidBuffers=false,streams=0,requests=0;
 const transport=new Proxy(client,{get(target,key){
  if(key==='getObject')return (...args:Parameters<typeof target.getObject>)=>{
   if(forbidBuffers&&(args[0].Key==='fixture.whl'||args[0].Key.includes('-sha256-')))assert.fail('package content must stream');
   return target.getObject(...args);
  };
  if(key==='getObjectStream')return (...args:Parameters<typeof target.getObjectStream>)=>{if(args[0].Key==='fixture.whl'||args[0].Key.includes('-sha256-'))streams++;return target.getObjectStream(...args);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const root=createMemoryFuseFileSystem();
 const remote=createS3FuseFileSystem({bucket:'packages',transport});
 const fs=createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:'/packages',core:remote,readOnly:false}]);
 const environment=createPythonPackageEnvironment({cacheDirectory:'/packages/cache',authorize:()=>true,transport:async()=>{
  requests++;return {status:200,statusText:'OK',headers:[],body:(async function*(){yield bytes;})(),async dispose(){}};
 }});
 const context={fs,cwd:'/',signal:new AbortController().signal};
 const url=cached?'https://packages.example/fixture.whl':'file:///packages/fixture.whl';
 try{
  if(cached){
   const seed=await environment.prepare(context);
   try{await environment.dispatch('package-open',[seed.session,url],context);}finally{await environment.finish(seed);}
  }
  if(cached&&corrupt){
   const [runtime]=await readFuseDirectory(fs,'/packages/cache');assert.ok(runtime);
   const directory='/packages/cache/'+new TextDecoder().decode(runtime.name);
   const artifact=(await readFuseDirectory(fs,directory)).find(entry=>new TextDecoder().decode(entry.name).includes('-sha256-'));assert.ok(artifact);
   await writeFuseFile(fs,directory+'/'+new TextDecoder().decode(artifact.name),new Uint8Array(bytes.length).fill(43));
  }
  forbidBuffers=true;streams=0;
  const start=await environment.prepare({...context,offline:true});
  try{
   const opening=environment.dispatch('package-open',[start.session,url,corrupt&&!cached?'0'.repeat(64):undefined],context);
   if(corrupt)await assert.rejects(opening,/integrity mismatch/);
   else {
    const opened=await opening as {key:string;size:number};
    assert.equal(opened.size,bytes.length);
    assert.deepEqual(await environment.dispatch('package-read',[start.session,opened.key,65530,16],context),Array(16).fill(42));
   }
   assert.equal(streams,1);
   assert.equal(requests,cached?1:0);
  }finally{await environment.finish(start);}
 }finally{await environment.dispose();}
 assert.deepEqual(await readFuseDirectory(root, '/'),[],'invocation staging must retire');
});

for(const noCache of [false,true])for(const outcome of ['success','integrity','upload','cancel'] as const){
 if(noCache&&outcome==='upload')continue;
 test(`network wheels stage in caller storage before weak-cache publication; noCache=${noCache}; outcome=${outcome}`,async testContext=>{
  const client=new MockS3Client({buckets:['packages']}),root=createMemoryFuseFileSystem();
  const core=root,activeScratch=new Set<FuseFileHandle>();
  const createAnonymous=core.createAnonymous!,release=core.release;
  core.createAnonymous=testContext.mock.fn(async(...args:Parameters<typeof createAnonymous>)=>{
   assert.equal(args[0],core.root);
   const created=await createAnonymous(...args);activeScratch.add(created.fh);return created;
  });
  testContext.mock.method(core,'release',async(...args:Parameters<typeof release>)=>{
   await release(...args);activeScratch.delete(args[1]);
  });
  const controller=new AbortController(),reason=new Error('cancel cache upload');
  const bytes=new Uint8Array(131079).fill(42);
  let uploads=0,maximum=0,disposed=0,requests=0;
  const transport=new Proxy(client,{get(target,key){
   if(key==='putObjectStream')return async(...args:Parameters<typeof target.putObjectStream>)=>{
    if(!args[0].Key.includes('-sha256-'))return target.putObjectStream(...args);
    uploads++;
    const source=args[0].Body;
    return target.putObjectStream({...args[0],Body:(async function*(){for await(const chunk of source){
     maximum=Math.max(maximum,chunk.length);
     if(outcome==='upload')throw new Error('cache upload failed');
     if(outcome==='cancel')controller.abort(reason);
     yield chunk;
    }})()},args[1]);
   };
   const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  const remote=createS3FuseFileSystem({bucket:'packages',transport});
  const fs=createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:'/packages',core:remote,readOnly:false}]),context={fs,cwd:'/',signal:controller.signal};
  const environment=createPythonPackageEnvironment({cacheDirectory:'/packages/cache',noCache,authorize:()=>true,transport:async()=>{
   requests++;
   return {status:200,statusText:'OK',headers:[],body:(async function*(){
    assert.ok(activeScratch.size>0,'download must retain caller storage before pulling bytes');
    for(let offset=0;offset<bytes.length;offset+=32768){
     if(noCache&&outcome==='cancel')controller.abort(reason);
     yield bytes.subarray(offset,offset+32768);
    }
   })(),async dispose(){disposed++;}};
  }});
  const start=await environment.prepare(context),url='https://packages.example/streamed.whl';
  try{
   const opened=environment.dispatch('package-open',[start.session,url,outcome==='integrity'?'0'.repeat(64):undefined],context);
   if(outcome!=='success')await assert.rejects(opened,outcome==='integrity'?/integrity mismatch/:outcome==='upload'?{code:'EIO'}:()=>controller.signal.aborted);
   else{
    const artifact=await opened as {key:string;size:number};
    assert.equal(artifact.size,bytes.length);
    assert.deepEqual(await environment.dispatch('package-read',[start.session,artifact.key,65530,16],context),Array(16).fill(42));
   }
  }finally{await environment.finish(start);}
  assert.equal(activeScratch.size,0,'download staging handles retire');
  assert.equal(disposed,1);assert.equal(uploads,noCache||outcome==='integrity'?0:1);
  assert.ok(maximum<=65536);
  assert.deepEqual(await readFuseDirectory(root, '/'),[],'download staging retires');
  if(!noCache){
   const offlineContext={...context,signal:new AbortController().signal};
   const offline=await environment.prepare({...offlineContext,offline:true});
   try{
    const opened=environment.dispatch('package-open',[offline.session,url],offlineContext);
    if(outcome==='success'){
     const artifact=await opened as {key:string};
     assert.deepEqual(await environment.dispatch('package-read',[offline.session,artifact.key,0,2],offlineContext),[42,42]);
    }else await assert.rejects(opened,/Offline package cache miss/);
   }finally{await environment.finish(offline);}
  }
  await environment.dispose();assert.equal(requests,1);assert.deepEqual(await readFuseDirectory(root, '/'),[]);
 });
}

for(const strongCache of [false,true])test(`extraction and ZIP index storage admit capable cache parents or caller cwd; strongCache=${strongCache}`,async testContext=>{
 const root=createMemoryFuseFileSystem();await mkdirFusePath(root, '/work');
 const cache=strongCache?createMemoryFuseFileSystem():createS3FuseFileSystem({bucket:'packages',transport:new MockS3Client({buckets:['packages']})});
 const fs=createMountFuseFileSystem([{path:'/',core:root,readOnly:false},{path:'/cache',core:cache,readOnly:false}]);
 const scratchCore=strongCache?cache:root;
 const scratchParent=await resolveFusePath(scratchCore,strongCache?'/':'/work');
 testContext.after(()=>scratchParent.forget());
 const activeScratch=new Set<FuseFileHandle>();let scratchFiles=0;
 const createAnonymous=scratchCore.createAnonymous!,release=scratchCore.release;
 scratchCore.createAnonymous=testContext.mock.fn(async(...args:Parameters<typeof createAnonymous>)=>{
  assert.equal(args[0],scratchParent.ino);
  const created=await createAnonymous(...args);activeScratch.add(created.fh);scratchFiles++;return created;
 });
 testContext.mock.method(scratchCore,'release',async(...args:Parameters<typeof release>)=>{
  await release(...args);activeScratch.delete(args[1]);
 });
 const context={fs,cwd:'/work',signal:new AbortController().signal};
 const environment=createPythonPackageEnvironment({cacheDirectory:'/cache'}),start=await environment.prepare(context);
 try{
  const directory=await environment.dispatch('package-root',[start.session],context) as string;
  assert.ok(directory.startsWith((strongCache?'/cache':'/work')+'/.python-install-'),directory);
  await writeFuseFile(fs,directory+'/payload',new Uint8Array([42]));
  const index=(operation:string,...args:unknown[])=>environment.dispatch('package-index',[start.session,operation,...args],context);
  await index('start');
  // Small indexes stay in memory; exceed that tier to exercise anonymous storage.
  for(let i=0;i<130;i++)await index('append',i===129?'fixture':'file-'+i,'0','payload');
  await index('seal','7');
  assert.deepEqual(JSON.parse(await index('name','fixture',0) as string),['payload','7']);
  assert.ok(scratchFiles>0,'ZIP indexes must use caller-owned anonymous storage');
  assert.ok(activeScratch.size>0,'sealed indexes retain their storage until session cleanup');
  assert.ok((await readFuseDirectory(fs,strongCache?'/cache':'/work')).every(entry=>!new TextDecoder().decode(entry.name).startsWith('.zip-metadata-')));
 }finally{await environment.finish(start);await environment.dispose();}
 assert.equal(activeScratch.size,0,'session cleanup releases every anonymous scratch handle');
 assert.deepEqual(await readFuseDirectory(root, '/work'),[]);assert.deepEqual(await readFuseDirectory(cache, '/'),[]);
});
