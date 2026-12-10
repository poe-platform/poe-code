import { mkdirFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, renameFusePath, setattrFusePath, statFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {toByteSource,type FuseFileSystem} from 'safe-bash-contracts';
import {createPythonSourceSnapshot} from './source-snapshot.js';

const context=(fs:FuseFileSystem,signal=new AbortController().signal)=>({fs,cwd:'/',env:{},signal,command:'python',args:[],stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(){}}});

test('source snapshots stream files and directories, preserve links and metadata, and apply native root exclusions',async()=>{
 const backing=createMemoryFuseFileSystem(),bytes=new Uint8Array(200001).fill(7);
 for(const path of ['/source/.tox','/source/.nox','/source/nested/.tox','/builds'])await mkdirFusePath(backing, path, {recursive:true});
 for(const path of ['/source/.tox/skip','/source/.nox/skip','/source/nested/.tox/keep'])await writeFuseFile(backing, path, new Uint8Array([1]));
 await writeFuseFile(backing, '/source/payload', bytes);await setattrFusePath(backing, '/source/payload', { mode: 0o751 });await setattrFusePath(backing, '/source/payload', {atimeNs: BigInt(1234) * 1000000n, mtimeNs: BigInt(5678) * 1000000n});
 await symlinkFusePath(backing, 'payload', '/source/link');await symlinkFusePath(backing, 'missing', '/source/dangling');await symlinkFusePath(backing, '.', '/source/cycle');
 let reads=0,closed=0,largest=0,enumerated=0;
 const fs=new Proxy(backing,{get(target,key){
  if(key==='opendir')return async(...args:Parameters<typeof target.opendir>)=>{enumerated++;return target.opendir(...args);};
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{reads++;largest=Math.max(largest,args[3]);return target.read(...args);};
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{closed++;await target.release(...args);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const snapshot=await createPythonSourceSnapshot('/source','/builds',context(fs));
 try{
  assert.deepEqual(await readFuseFile(backing, snapshot.path+'/payload'),bytes);
  assert.equal((await statFusePath(backing, snapshot.path+'/payload')).mode!&0o7777,0o751);
  assert.equal((await statFusePath(backing, snapshot.path+'/payload')).mtimeNs,5678000000n);
  assert.equal(await readlinkFusePath(backing, snapshot.path+'/link'),'payload');
  assert.equal(await readlinkFusePath(backing, snapshot.path+'/dangling'),'missing');
  assert.equal(await readlinkFusePath(backing, snapshot.path+'/cycle'),'.');
  await assert.rejects(statFusePath(backing, snapshot.path+'/.tox'),{code:'ENOENT'});
  await assert.rejects(statFusePath(backing, snapshot.path+'/.nox'),{code:'ENOENT'});
  assert.deepEqual(await readFuseFile(backing, snapshot.path+'/nested/.tox/keep'),new Uint8Array([1]));
  await writeFuseFile(backing, '/source/payload', new Uint8Array([9]));
  assert.deepEqual(await readFuseFile(backing, snapshot.path+'/payload'),bytes);
  assert.equal(closed,2);assert.ok(reads>3);assert.ok(largest<=65536);assert.equal(enumerated,3);
 }finally{await snapshot.dispose();await snapshot.dispose();}
 assert.deepEqual(await readFuseDirectory(backing, '/builds'),[]);
 assert.deepEqual(await readFuseFile(backing, '/source/payload'),new Uint8Array([9]));
});

test('a snapshot nested inside the source excludes its own target without recursion',async()=>{
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/source');await writeFuseFile(fs, '/source/file', new Uint8Array([1]));
 const snapshot=await createPythonSourceSnapshot('/source','/source',context(fs));
 try{assert.deepEqual((await readFuseDirectory(fs, snapshot.path)).map(entry=>new TextDecoder().decode(entry.name)),['file']);}finally{await snapshot.dispose();}
 assert.deepEqual((await readFuseDirectory(fs, '/source')).map(entry=>new TextDecoder().decode(entry.name)),['file']);
});

test('disposal refuses a substituted snapshot directory and preserves unrelated entries',async()=>{
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/source');await mkdirFusePath(fs, '/builds');
 const snapshot=await createPythonSourceSnapshot('/source','/builds',context(fs));
 await renameFusePath(fs, snapshot.path, '/moved');await mkdirFusePath(fs, snapshot.path);await writeFuseFile(fs, snapshot.path+'/keep', new Uint8Array([1]));
 await assert.rejects(snapshot.dispose(),/identity/);
 assert.deepEqual(await readFuseFile(fs, snapshot.path+'/keep'),new Uint8Array([1]));assert.equal((await statFusePath(fs, '/moved')).type,'directory');
});

test('cancelled copy waits for its retained reader before removing the incomplete snapshot',async()=>{
 const backing=createMemoryFuseFileSystem();await mkdirFusePath(backing, '/source');await mkdirFusePath(backing, '/builds');await writeFuseFile(backing, '/source/file', new Uint8Array([1]));
 const controller=new AbortController();let enter!:()=>void,release!:()=>void,closed=false;
 const started=new Promise<void>(resolve=>{enter=resolve;}),gate=new Promise<void>(resolve=>{release=resolve;});
 const fs=new Proxy(backing,{get(target,key){
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{enter();await gate;return target.read(...args);};
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{closed=true;await target.release(...args);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const running=createPythonSourceSnapshot('/source','/builds',context(fs,controller.signal)),reason=new Error('cancel copy');
 const rejected=assert.rejects(running,error=>error===reason);
 await started;controller.abort(reason);await Promise.resolve();assert.equal(closed,false);release();await rejected;
 assert.equal(closed,true);assert.deepEqual(await readFuseDirectory(backing, '/builds'),[]);
});

test('missing bounded directory capability refuses snapshot creation before effects',async()=>{
 const backing=createMemoryFuseFileSystem();await mkdirFusePath(backing, '/source');await mkdirFusePath(backing, '/builds');
 const fs=new Proxy(backing,{get(target,key){if(key==='opendir')return undefined;const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;}});
 await assert.rejects(createPythonSourceSnapshot('/source','/builds',context(fs)),/directory/);
 assert.deepEqual(await readFuseDirectory(backing, '/builds'),[]);
});

test('source copies retire each retained reader across multiple files',async()=>{
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/source');await mkdirFusePath(fs, '/builds');
 for(let index=0;index<5;index++)await writeFuseFile(fs, '/source/'+index, new Uint8Array([index]));
 const cleanups:Array<()=>void|Promise<void>>=[];
 const snapshot=await createPythonSourceSnapshot('/source','/builds',{...context(fs),registerCleanup(cleanup){cleanups.push(cleanup);}});
 try{assert.equal(cleanups.length,0);}finally{await snapshot.dispose();}
});

test('a raced destination symlink cannot redirect source-copy writes outside the owned tree',async()=>{
 const backing=createMemoryFuseFileSystem();await mkdirFusePath(backing, '/source');await mkdirFusePath(backing, '/builds');await mkdirFusePath(backing, '/outside');await writeFuseFile(backing, '/source/file', new Uint8Array([1]));
 await setattrFusePath(backing, '/source/file', { mode: 0o751 });await writeFuseFile(backing, '/outside/file', new Uint8Array([9]));await setattrFusePath(backing, '/outside/file', { mode: 0o600 });
 let replaced=false;
 const fs=new Proxy(backing,{get(target,key){
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{
   if(!replaced){replaced=true;const [entry]=await readFuseDirectory(backing, '/builds');const root='/builds/'+new TextDecoder().decode(entry!.name);await renameFusePath(backing, root, '/moved');await symlinkFusePath(backing, '/outside', root);}
   return target.read(...args);
  };
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await assert.rejects(createPythonSourceSnapshot('/source','/builds',context(fs)));
 assert.deepEqual(await readFuseFile(backing, '/outside/file'),new Uint8Array([9]));
 assert.equal((await statFusePath(backing, '/outside/file')).mode!&0o7777,0o600);
});
