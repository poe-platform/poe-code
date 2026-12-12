import { mkdirFusePath, readFuseDirectory, readlinkFusePath, symlinkFusePath } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {toByteSource} from 'safe-bash-contracts';
import {createPythonSourceSnapshot} from './source-snapshot.js';

test('source-copy exclusions and symlink policy match recorded pip',async()=>{
 const fs=createMemoryFuseFileSystem();
 for(const path of ['/source/.tox','/source/.nox','/source/nested/.tox','/source/builds'])await mkdirFusePath(fs, path, {recursive:true});
 await symlinkFusePath(fs, 'missing', '/source/link');
 const snapshot=await createPythonSourceSnapshot('/source','/source/builds',{fs:fs,cwd:'/',env:{},signal:new AbortController().signal,command:'python',args:[],stdin:toByteSource(''),stdout:{async write(){}},stderr:{async write(){}}});
 try{
  const actual:Record<string,string[]>={};
  for(const path of ['.','nested','builds'])actual[path]=(await readFuseDirectory(fs, snapshot.path+'/'+path)).map(entry=>new TextDecoder().decode(entry.name)).sort();
  // Recorded from pip 21.2.4 on CPython 3.11.14.
  assert.deepEqual(actual,{'.':['builds','link','nested'],nested:['.tox'],builds:[]});
  assert.equal(await readlinkFusePath(fs, snapshot.path+'/link'),'missing');
 }finally{await snapshot.dispose();}
});
