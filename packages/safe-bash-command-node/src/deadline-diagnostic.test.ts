import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

for(const source of [
  `console.log('armed');while(true){}`,
  `setImmediate(()=>{console.log('armed');while(true){}})`,
  `process.on('exit',()=>{console.log('armed');while(true){}});throw new Error('earlier guest error');`,
])test('CPU interrupts identify the exceeded deadline: '+source,async t=>{
  let armed=false,checks=0,stderr='',stdout='',opened=0,released=0;
  t.mock.method(Date,'now',()=>armed&&++checks>10?5001:0);
  const memory=createMemoryFuseFileSystem();
  const fs=new Proxy(memory,{get(target,key){
    if(key==='create')return async(...args:Parameters<NonNullable<typeof memory.create>>)=>{const result=await target.create!(...args);opened++;return result;};
    if(key==='release')return async(...args:Parameters<typeof memory.release>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  try{
    const result=await createNodeCommand({limits:{timeoutMs:5000}}).execute({command:'node',args:['-e',`require('fs').openSync('/retained','w');${source}`],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);armed=true;}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    assert.equal(result.exitCode,1);assert.equal(stdout,'armed\n');assert.equal(stderr,'node: Node execution deadline exceeded\n');assert.equal(opened,1);assert.equal(released,opened);
  }finally{await memory.destroy();}
});
