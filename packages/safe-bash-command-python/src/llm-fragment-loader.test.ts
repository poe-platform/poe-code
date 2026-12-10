import { readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import assert from 'node:assert/strict';
import test from 'node:test';
import {loadLlmPluginFragments} from 'safe-bash-command-llm';
import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
import {createPythonLlmFragmentLoader} from './llm-fragment-loader.js';

function fixture(){
 let terminated=0;
 const loader=createPythonLlmFragmentLoader({plugins:['fixture'],createExecutor:()=>({terminate(){terminated++;},async run(start){
  start.onReady();
  const send=(value:any)=>start.host!.request({version:1,operation:'call',capability:'llm_fragments',value});
  assert.deepEqual(await send({op:'request'}),{prefix:'native',value:'input',plugins:['fixture']});
  await send({op:'begin',type:'text'});
  await send({op:'text',text:'hello'});
  if(!await send({op:'end'}))return 0;
  await send({op:'begin',type:'attachment',mimeType:'application/octet-stream',id:'binary'});
  await send({op:'bytes',bytes:[0,255]});
  await send({op:'end'});
  return 0;
 }})},'native');
 return {loader,terminated:()=>terminated};
}
test('native fragment loader yields text and binary sources and retires the session',async()=>{
 const f=fixture(),fs=createMemoryFuseFileSystem(),values:any[]=[];
 for await(const fragment of f.loader('input',{fs:fs,cwd:'/',signal:new AbortController().signal,maxBytes:1000})){
  const bytes:number[]=[];for await(const chunk of fragment.source.bytes)bytes.push(...chunk);
  values.push({type:fragment.type,bytes,...fragment.type==='attachment'?{mime:fragment.mimeType,id:fragment.id}:{}});
 }
 assert.deepEqual(values,[{type:'text',bytes:[104,101,108,108,111]},{type:'attachment',bytes:[0,255],mime:'application/octet-stream',id:'binary'}]);
 assert.equal(f.terminated(),1);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});
test('early fragment return retires borrowed storage and interpreter',async()=>{
 const f=fixture(),fs=createMemoryFuseFileSystem();
 for await(const fragment of f.loader('input',{fs:fs,cwd:'/',signal:new AbortController().signal,maxBytes:1000})){assert.equal(fragment.type,'text');break;}
 assert.equal(f.terminated(),1);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});

test('fragment admission failure retires every staged source',async()=>{
 const f=fixture(),fs=createMemoryFuseFileSystem();
 await assert.rejects(async()=>{for await(const fragment of f.loader('input',{fs:fs,cwd:'/',signal:new AbortController().signal,maxBytes:6}))for await(const ignored of fragment.source.bytes){assert.ok(ignored instanceof Uint8Array);}},/byte limit/);
 assert.equal(f.terminated(),1);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});
test('cancellation between fragments retires the interpreter and borrowed output',async()=>{
 const f=fixture(),fs=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error('cancel fragments');
 await assert.rejects(async()=>{for await(const fragment of f.loader('input',{fs:fs,cwd:'/',signal:controller.signal,maxBytes:1000})){assert.equal(fragment.type,'text');controller.abort(reason);}},error=>error===reason);
 assert.equal(f.terminated(),1);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});

function protocolLoader(run:(send:(value:any)=>Promise<any>)=>Promise<void>){
 return createPythonLlmFragmentLoader({createExecutor:()=>({terminate(){},async run(start){
  start.onReady();await run(value=>start.host!.request({version:1,operation:'call',capability:'llm_fragments',value}));return 0;
 }})},'fixture');
}
test('fragment metadata does not reduce raw content admission',async()=>{
 const f=fixture(),fs=createMemoryFuseFileSystem();let count=0;
 for await(const fragment of f.loader('input',{fs:fs,cwd:'/',signal:new AbortController().signal,maxBytes:7})){
  for await(const chunk of fragment.source.bytes)count+=chunk.length;
 }
 assert.equal(count,7);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});
test('URL fragments remain lazy and use only injected transport',async()=>{
 let requests=0;const fs=createMemoryFuseFileSystem();
 const loader=protocolLoader(async send=>{await send({op:'begin',type:'attachment',mimeType:'text/plain',id:'url',url:'https://fixture.test/data'});await send({op:'end'});});
 for await(const fragment of loader('input',{fs:fs,cwd:'/',signal:new AbortController().signal,maxBytes:2,capabilities:{fetch:async()=>{requests++;return new Response(new Uint8Array([1,2]));}}})){
  assert.equal(requests,0);const bytes=[];for await(const chunk of fragment.source.bytes)bytes.push(...chunk);assert.deepEqual(bytes,[1,2]);
 }
 assert.equal(requests,1);assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});
for(const message of [{op:'text',text:'bad'},{op:'begin',type:'attachment',id:1,mimeType:'text/plain'},{op:'invalid'}])test('invalid fragment protocol is rejected: '+JSON.stringify(message),async()=>{
 const fs=createMemoryFuseFileSystem(),loader=protocolLoader(async send=>{await send(message);});
 await assert.rejects(async()=>{for await(const fragment of loader('input',{fs:fs,cwd:'/',signal:new AbortController().signal,maxBytes:100})){assert.fail(JSON.stringify(fragment));}});
 assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});
test('native failure after staged content preserves its message and retires storage',async()=>{
 const fs=createMemoryFuseFileSystem(),loader=protocolLoader(async send=>{await send({op:'begin',type:'text'});await send({op:'text',text:'partial'});await send({op:'error',message:'native loader failure'});});
 await assert.rejects(async()=>{for await(const fragment of loader('input',{fs:fs,cwd:'/',signal:new AbortController().signal,maxBytes:100})){assert.fail(JSON.stringify(fragment));}},/native loader failure/);
 assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});

test('native fragment output reaches caller streams without becoming fragment data',async()=>{
 let output='',error='';
 const fs=createMemoryFuseFileSystem();
 const loader=createPythonLlmFragmentLoader({createExecutor:()=>({terminate(){},async run(start){
  start.onReady();
  await start.dispatch({op:'stdout',args:[[111,117,116]]});
  await start.dispatch({op:'stderr',args:[[101,114,114]]});
  return 0;
 }})},'fixture');
 const context={fs:fs,cwd:'/',signal:new AbortController().signal,maxBytes:0,
  stdout:{async write(bytes:Uint8Array){output+=new TextDecoder().decode(bytes);}},
  stderr:{async write(bytes:Uint8Array){error+=new TextDecoder().decode(bytes);}}};
 for await(const fragment of loader('',context))assert.fail(JSON.stringify(fragment));
 assert.equal(output,'out');assert.equal(error,'err');assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});


test('outer fragment cancellation retains caller ownership of interpreter retirement',async()=>{
 let began!:()=>void,release!:()=>void,retired=false;
 const started=new Promise<void>(resolve=>{began=resolve;}),termination=new Promise<void>(resolve=>{release=resolve;});
 const cleanups:Array<()=>void|Promise<void>>=[],controller=new AbortController(),fs=createMemoryFuseFileSystem();
 const loader=createPythonLlmFragmentLoader({createExecutor:()=>({async terminate(){await termination;retired=true;},async run(start){start.onReady();began();await new Promise<void>(resolve=>start.signal.addEventListener('abort',()=>resolve(),{once:true}));return 0;}})},'native');
 const context={fs:fs,cwd:'/',signal:controller.signal,maxBytes:1000,registerCleanup:(cleanup:()=>void|Promise<void>)=>{cleanups.push(cleanup);}};
 const iterator=loadLlmPluginFragments('native:input',new Map([['native',loader]]),context);
 const pending=iterator.next();await started;controller.abort(new Error('stop fragment'));await assert.rejects(pending,/stop fragment/);
 try{assert.ok(cleanups.length>0);assert.equal(retired,false);}finally{release();}
 await Promise.all(cleanups.map(cleanup=>Promise.resolve().then(cleanup).catch(error=>{assert.match(String(error),/stop fragment/);})));assert.equal(retired,true);
});

test('caller cleanup waits for partially written anonymous fragment release',async()=>{
 let began!:()=>void,removing!:()=>void,release!:()=>void;
 const started=new Promise<void>(resolve=>{began=resolve;}),removalStarted=new Promise<void>(resolve=>{removing=resolve;}),removal=new Promise<void>(resolve=>{release=resolve;});
 const fs=createMemoryFuseFileSystem(),core=fs,retire=core.release;
 core.release=async(...args)=>{removing();await removal;await retire(...args);};
 const cleanups:Array<()=>void|Promise<void>>=[],controller=new AbortController();
 const loader=createPythonLlmFragmentLoader({createExecutor:()=>({terminate(){},async run(start){
  start.onReady();const send=(value:any)=>start.host!.request({version:1,operation:'call',capability:'llm_fragments',value});
  await send({op:'begin',type:'text'});await send({op:'text',text:'partial'});began();
  await new Promise<void>(resolve=>start.signal.addEventListener('abort',()=>resolve(),{once:true}));return 0;
 }})},'native');
 const context={fs:fs,cwd:'/',signal:controller.signal,maxBytes:1000,registerCleanup:(cleanup:()=>void|Promise<void>)=>{cleanups.push(cleanup);}};
 const pending=loadLlmPluginFragments('native:input',new Map([['native',loader]]),context).next();
 await started;controller.abort(new Error('stop staged fragment'));await assert.rejects(pending,/stop staged fragment/);
 let cleaned=false;const cleanup=Promise.all(cleanups.map(callback=>callback())).then(()=>{cleaned=true;});
 try{await removalStarted;await new Promise<void>(resolve=>setImmediate(resolve));assert.equal(cleaned,false);}finally{release();await cleanup;}
 assert.deepEqual(await readFuseDirectory(fs, '/'),[]);
});
