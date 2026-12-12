import { mkdirFusePath, readFuseDirectory, readFuseFile, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {createPythonSourcePackageEnvironment} from './source-environment.js';
// Recorded from pip 21.2.4 on CPython 3.11.14.
for(const [fragment,original] of [
  [
    "subdirectory=src/pkg",
    "/source/src/pkg"
  ],
  [
    "subdirectory=src%2Fpkg",
    "/source/src%2Fpkg"
  ],
  [
    "subdirectory=src+pkg",
    "/source/src+pkg"
  ],
  [
    "subdirectory=one&subdirectory=two",
    "/source/one"
  ],
  [
    "subdirectory=界",
    "/source/界"
  ],
  [
    "subdirectory=",
    "/source/"
  ],
  [
    "other=first&subdirectory=second",
    "/source/second"
  ]
] as const)test('source URL subdirectory selection matches recorded pip: '+fragment,async()=>{
 const requirement='file:///source#'+fragment;
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, original, {recursive:true});await mkdirFusePath(fs, '/builds');
 await writeFuseFile(fs, original+'/proof', new TextEncoder().encode(fragment));let inspected=false;
 const environment=createPythonSourcePackageEnvironment({}, {directory:'/builds',python:{createExecutor:()=>({terminate(){},async run(start){
  const send=(value:any)=>start.host!.request({version:1,operation:'call',capability:'python_build',value});
  const request=await send({op:'request'}) as any;
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, request.source+'/proof')),fragment);let result:unknown;
  if(request.hook==='read_build_system'){inspected=true;result=null;}
  else if(request.hook==='get_requires_for_legacy_wheel')result=[];
  else{assert.equal(request.hook,'build_legacy_wheel');result='fixture-1-py3-none-any.whl';await writeFuseFile(fs, request.wheelDirectory+'/'+result, Uint8Array.of(42));}
  await send({op:'text',text:JSON.stringify(result)});await send({op:'done'});return 0;
 }})}});
 try{
  const receipt=await environment.prepare({fs:fs,cwd:'/',signal:new AbortController().signal,requirements:[requirement],env:{},stdout:{async write(){}},stderr:{async write(){}}});
  await environment.finish(receipt);assert.equal(inspected,true);
  assert.ok((await readFuseDirectory(fs, '/builds')).every(entry=>!new TextDecoder().decode(entry.name).startsWith('.python-')));
 }finally{await environment.dispose();}
});

for(const link of ['../outside','linked'])test('source subdirectories cannot escape the owned source tree: '+link,async()=>{
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, '/source');await mkdirFusePath(fs, '/outside');await mkdirFusePath(fs, '/builds');await symlinkFusePath(fs, '/outside', '/source/linked');let runs=0;
 const environment=createPythonSourcePackageEnvironment({}, {directory:'/builds',python:{createExecutor:()=>{runs++;throw new Error('must not run backend');}}});
 try{
  await assert.rejects(environment.prepare({fs:fs,cwd:'/',signal:new AbortController().signal,requirements:['file:///source#subdirectory='+link],env:{},stdout:{async write(){}},stderr:{async write(){}}}),/subdirectory escapes/);
  assert.equal(runs,0);assert.deepEqual(await readFuseDirectory(fs, '/builds'),[]);assert.deepEqual(await readFuseDirectory(fs, '/outside'),[]);
 }finally{await environment.dispose();}
});
