import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import {test} from 'node:test';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {openCommandFile} from './filesystem-descriptor.js';

test('descriptor operations reuse cancellation composition for repeated and alternating callers',async()=>{
 const memory=createMemoryFuseFileSystem();await writeFuseFile(memory, '/file',new Uint8Array());
 const observed:AbortSignal[]=[];
 const fs=new Proxy(memory,{get(target,key){
  if(key==='getattr')return async(...args:Parameters<typeof target.getattr>)=>{
   if(args[1]!==undefined)observed.push(args[2]!.signal!);
   return target.getattr(...args);
  };
  const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
 }});
 const owner=new AbortController(),first=new AbortController(),second=new AbortController();
 const descriptor=await openCommandFile({fs,signal:owner.signal},'/file',{access:'read',flag:'r'});
 observed.length=0;
 try{
  for(const signal of [first.signal,first.signal,second.signal,first.signal,second.signal])await descriptor.getattr({signal});
  assert.equal(observed[0],observed[1]);assert.equal(observed[0],observed[3]);assert.equal(observed[2],observed[4]);
  first.abort('caller stopped');assert.equal(observed[0]!.reason,'caller stopped');assert.equal(observed[2]!.aborted,false);
  owner.abort('owner stopped');assert.equal(observed[2]!.reason,'owner stopped');
 }finally{await descriptor.release();}
});
