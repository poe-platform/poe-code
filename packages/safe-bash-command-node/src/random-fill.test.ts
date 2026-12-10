import assert from 'node:assert/strict';
import { randomFillSync } from 'node:crypto';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source:string,options?:NodeCommandsOptions){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand(options).execute({command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });return {...result,stdout,stderr};
  }finally{await fs.destroy();}
}

test('randomFillSync fills typed-array elements, DataViews and ArrayBuffers in place without touching surrounding bytes',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;view.fill(0x5a);return view;});
  const result=await run(`
    import {randomFillSync} from 'node:crypto';const a=require('assert/strict');
    for(const Type of [Int8Array,Uint8Array,Uint8ClampedArray,Int16Array,Uint16Array,Int32Array,Uint32Array,Float32Array,Float64Array,BigInt64Array,BigUint64Array]){
      const bytes=new Uint8Array(48).fill(7),view=new Type(bytes.buffer,8,4),width=Type.BYTES_PER_ELEMENT;
      a.equal(randomFillSync(view,1,2),view);
      a.ok(bytes.subarray(0,8+width).every(n=>n===7));a.ok(bytes.subarray(8+width,8+3*width).every(n=>n===0x5a));a.ok(bytes.subarray(8+3*width).every(n=>n===7));
    }
    const bytes=new Uint8Array(12).fill(7),view=new DataView(bytes.buffer,3,6);
    a.equal(randomFillSync(view,1.9,2.9),view);a.equal(Array.from(bytes).join(','),'7,7,7,7,90,90,7,7,7,7,7,7');
    a.equal(randomFillSync(bytes.buffer,10),bytes.buffer);a.equal(bytes[9],7);a.equal(bytes[10],90);a.equal(bytes[11],90);
    const buffer=Buffer.alloc(4,7);a.equal(randomFillSync(buffer,1,2),buffer);a.equal(buffer.toString('hex'),'075a5a07');
    const fractional=new Uint16Array(3);randomFillSync(fractional,0.75,0.75);a.equal(Buffer.from(fractional.buffer).toString('hex'),'005a00000000');
    const empty=new Uint8Array(0);a.equal(randomFillSync(empty),empty);a.equal(randomFillSync(buffer,4,0),buffer);
    const large=Buffer.alloc(70000);a.equal(randomFillSync(large),large);a.ok(large.every(n=>n===90));console.log('random fills');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'random fills\n');assert.equal(calls,17);
});

test('randomFillSync validates types and bounds with native Node error codes before requesting randomness',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;return view;});
  function probe(fill:typeof randomFillSync){
    const rows=[];
    const values:unknown[][]=[...[null,undefined,[],{},'bytes',new Proxy(new Uint8Array(4),{})].map(value=>[value]),
      ...[null,'1',true,{},NaN,-1,Infinity,5,4.1].map(offset=>[new Uint8Array(4),offset,0]),
      ...[null,'1',true,{},NaN,-1,Infinity,5,4.1].map(size=>[new Uint8Array(4),0,size]),
      [new Uint16Array(4),3,2],[new DataView(new ArrayBuffer(4)),3,2],[new ArrayBuffer(4),3,2]];
    for(const args of values){try{Reflect.apply(fill,undefined,args);rows.push('accepted');}catch(error){const value=error as Error&{code?:string};rows.push([value.name,value.code]);}}
    return rows;
  }
  const result=await run(`console.log(JSON.stringify((${probe.toString()})(require('crypto').randomFillSync)));`);
  assert.equal(result.exitCode,0,result.stderr);assert.deepEqual(JSON.parse(result.stdout),probe(randomFillSync));assert.equal(calls,0);
});

test('randomFillSync cannot bypass the invocation crypto budget by catching a fill failure',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;return view;});
  const result=await run(`try{require('crypto').randomFillSync(new Uint8Array(9));}catch{}`,{limits:{fileBytes:8}});
  assert.equal(result.exitCode,1);assert.match(result.stderr,/crypto limit exceeded/);assert.equal(calls,0);
});
