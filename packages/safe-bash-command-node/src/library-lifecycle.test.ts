import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

for(const module of [false,true])for(const cause of ['caller cancellation','deadline','cleanup'])test(`a pending ${module?'ESM':'CJS'} library loader releases the invocation on ${cause}`,async t=>{
  const deadline=cause==='deadline';
  if(deadline){t.mock.timers.enable({apis:['setTimeout']});t.mock.method(performance,'now',()=>0);}
  const fs=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('cancel pending library');
  let enter!:()=>void,finish!:(value:{source:string;names:string[]})=>void;
  const entered=new Promise<void>(resolve=>{enter=resolve;});
  const loader=new Promise<{source:string;names:string[]}>((resolve)=>{finish=resolve;});
  const command=createNodeCommand({...(deadline?{limits:{timeoutMs:5000}}:{}),libraries:[{pending:()=>{enter();return loader;}}]});
  let stderr='',cleanup:(()=>void|Promise<void>)|undefined,cleaned:Promise<void>|undefined;
  const execution=Promise.resolve(command.execute({
    registerCleanup(callback){cleanup=callback;},
    command:'node',args:module?['--input-type=module','-e',`import 'pending';`]:['-e',`require('pending');`],
    fs,cwd:'/',env:{},signal:controller.signal,stdin:toByteSource(''),stdout:{async write(){assert.fail('cancelled library executed');}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
  }));
  const settled=execution.then(value=>({value}),error=>({error}));
  try{
    await entered;
    if(deadline)t.mock.timers.tick(5000);else if(cause==='cleanup')cleaned=Promise.resolve(cleanup!());else controller.abort(reason);
    const pending=Symbol('pending');
    const result=await Promise.race([settled,new Promise<typeof pending>(resolve=>setImmediate(()=>resolve(pending)))]);
    assert.ok(result!==pending,'cancellation must not await the consumer loader');
    if(cause!=='caller cancellation'){assert.ok('value' in result);assert.equal(result.value.exitCode,1);if(deadline)assert.match(stderr,/deadline exceeded/);await cleaned;}
    else {assert.ok('error' in result);assert.equal(result.error,reason);assert.equal(stderr,'');}
  }finally{
    finish({source:'console.log("late source must not run");',names:[]});await settled;await fs.destroy();
  }
});

test('cancelled loaders may reject late without poisoning the next invocation or retaining virtual handles',async()=>{
  const memory=createMemoryFuseFileSystem(),controller=new AbortController();
  let enter!:()=>void,finish!:(value:{source:string;names:string[]})=>void,rejectLoader!:(error:Error)=>void;
  const entered=new Promise<void>(resolve=>{enter=resolve;});
  const loader=new Promise<{source:string;names:string[]}>((resolve,reject)=>{finish=resolve;rejectLoader=reject;});
  let loads=0,opened=0,released=0,stdout='';
  const fs=new Proxy(memory,{get(target,key){
    if(key==='create')return async(...args:Parameters<NonNullable<typeof memory.create>>)=>{const result=await target.create!(...args);opened++;return result;};
    if(key==='release')return async(...args:Parameters<typeof memory.release>)=>{released++;return target.release(...args);};
    const value=Reflect.get(target,key);return typeof value==='function'?value.bind(target):value;
  }});
  const command=createNodeCommand({libraries:[{pending:()=>{if(++loads===1){enter();return loader;}return Promise.resolve({source:'module.exports=42;',names:[]});}}]});
  const context={command:'node',fs,cwd:'/',env:{},stdin:toByteSource(''),stdout:{async write(bytes:Uint8Array){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(){assert.fail('caller cancellation must propagate');}}};
  const reason=new Error('cancel load with open file');
  const first=Promise.resolve(command.execute({...context,signal:controller.signal,args:['-e',`require('fs').openSync('/retained','w');require('pending');`]}));
  const rejected=assert.rejects(first,error=>error===reason);
  try{
    await entered;controller.abort(reason);
    await rejected;assert.equal(opened,1);assert.equal(released,opened);
    rejectLoader(new Error('late loader rejection'));
    const result=await command.execute({...context,signal:new AbortController().signal,args:['-e',`console.log(require('pending'));`]});
    assert.equal(result.exitCode,0);assert.equal(stdout,'42\n');assert.equal(loads,2);
  }finally{finish({source:'',names:[]});await first.catch(()=>{});await memory.destroy();}
});
