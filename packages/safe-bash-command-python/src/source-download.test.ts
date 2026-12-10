import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {toByteSource} from 'safe-bash-contracts';
import {sha256} from 'safe-bash-checksum-engine/sha256';
import {snapshotPythonSourceArchive} from './source-download.js';
import {openPythonPackageFile} from './package-file.js';

for(const algorithm of ['md5','sha1','sha224','sha256','sha384','sha512'])for(const length of [0,55,56,65537]){
 test(`source snapshots preserve ${algorithm} integrity across ${length} bytes`,async()=>{
  const fs=createMemoryFuseFileSystem(),signal=new AbortController().signal;
  const input=Uint8Array.from({length},(_,i)=>(i*197+11)&255);
  await writeFuseFile(fs, '/source', input);
  const context={fs:fs,signal,cwd:'/',env:{},command:'python',args:[],stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(){}}};
  const digest=createHash(algorithm).update(input).digest('hex');
  await snapshotPythonSourceArchive('/source','/snapshot',`https://packages.example/source#${algorithm}=${digest}`,Infinity,context);
  assert.deepEqual(await readFuseFile(fs, '/snapshot'),input);
  const wrong=(digest[0]==='0'?'1':'0')+digest.slice(1);
  await assert.rejects(snapshotPythonSourceArchive('/source','/invalid',`https://packages.example/source#${algorithm}=${wrong}`,Infinity,context),/integrity mismatch/);
  assert.deepEqual(await readFuseFile(fs, '/source'),input);
 });
}

for(const abort of [false,true])test(`package hashing releases its Rust state after a failed read; abort=${abort}`,async t=>{
 const backing=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('read interrupted');
 await writeFuseFile(backing, '/wheel', Uint8Array.of(1,2,3));
 const allocated:ReturnType<typeof sha256.create>[]=[],create=sha256.create;
 t.mock.method(sha256,'create',()=>{const hash=create();allocated.push(hash);return hash;});
 let closed=false;
 const fs=new Proxy(backing,{get(target,key){
  if(key==='read')return async(...args:Parameters<typeof target.read>)=>{
   const bytes=await target.read(...args);if(!abort)throw reason;controller.abort(reason);return bytes;
  };
  if(key==='release')return async(...args:Parameters<typeof target.release>)=>{closed=true;await target.release(...args);};
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 await assert.rejects(openPythonPackageFile({fs,cwd:'/',signal:controller.signal},'/wheel',Infinity),error=>error===reason);
 assert.equal(closed,true);
 assert.equal(allocated.length,1);
 assert.throws(()=>allocated[0]!.update(new Uint8Array()),/finalized or destroyed/);
});
