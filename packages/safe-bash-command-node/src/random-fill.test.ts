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

test('randomFill preserves callback identity, view ranges, zero-length timing and promise wrapping',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;view.fill(0x5a);return view;});
  const result=await run(`
    import {randomFill} from 'node:crypto';const a=require('assert/strict'),order=[];
    const empty=Buffer.alloc(0);a.equal(randomFill(empty,function(error,value){a.equal(error,null);a.equal(value,empty);a.equal(arguments.length,2);order.push('empty');}),undefined);
    const bytes=Buffer.alloc(4,7);let invoked=false;
    a.equal(randomFill(bytes,1,2,function(error,value){a.equal(error,null);a.equal(value,bytes);a.equal(arguments.length,2);a.equal(value.toString('hex'),'075a5a07');invoked=true;order.push('callback');}),undefined);
    a.equal(invoked,false);order.push('entry');await Promise.resolve();order.push('microtask');
    const fill=require('util').promisify(randomFill);
    const view=new Uint16Array(4);a.equal(await fill(view,1),view);a.equal(Buffer.from(view.buffer).toString('hex'),'00005a5a5a5a5a5a');
    const buffer=new ArrayBuffer(3);a.equal(await fill(buffer),buffer);a.equal(Buffer.from(buffer).toString('hex'),'5a5a5a');
    const data=new DataView(new ArrayBuffer(8),2,4);a.equal(await fill(data,1,2),data);a.equal(Buffer.from(data.buffer).toString('hex'),'0000005a5a000000');
    a.equal(order.join(','),'empty,entry,microtask,callback');console.log('async random fills');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'async random fills\n');assert.equal(calls,4);
});

test('randomFill validates callbacks and invalid ranges synchronously without scheduling entropy',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;return view;});
  const result=await run(`
    const a=require('assert/strict'),fill=require('crypto').randomFill;let invoked=0;const callback=()=>{invoked++;};
    for(const [args,code] of [
      [[null,callback],'ERR_INVALID_ARG_TYPE'],[[new Uint8Array(4)],'ERR_INVALID_ARG_TYPE'],[[new Uint8Array(4),0,1,null],'ERR_INVALID_ARG_TYPE'],
      [[new Uint8Array(4),null,callback],'ERR_INVALID_ARG_TYPE'],[[new Uint8Array(4),undefined,1,callback],'ERR_INVALID_ARG_TYPE'],
      [[new Uint8Array(4),-1,callback],'ERR_OUT_OF_RANGE'],[[new Uint16Array(4),3,2,callback],'ERR_OUT_OF_RANGE'],
      [[new ArrayBuffer(4),1,callback],'ERR_OUT_OF_RANGE'],[[new DataView(new ArrayBuffer(4)),1,callback],'ERR_OUT_OF_RANGE'],
    ]){try{fill(...args);throw new Error('invalid call accepted');}catch(error){a.equal(error.code,code);}}
    await new Promise(resolve=>setImmediate(resolve));a.equal(invoked,0);console.log('validation');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'validation\n');assert.equal(calls,0);
});

test('randomFill reports entropy errors once and allows a later successful fill',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{if(++calls===1)throw new Error('entropy unavailable');view.fill(42);return view;});
  const result=await run(`
    const a=require('assert/strict'),fill=require('crypto').randomFill;let callbacks=0;
    await new Promise(resolve=>fill(Buffer.alloc(3),function(error,value){callbacks++;a.equal(arguments.length,1);a.equal(value,undefined);a.equal(error.message,'entropy unavailable');resolve();}));
    const bytes=await require('util').promisify(fill)(Buffer.alloc(3));a.equal(bytes.toString('hex'),'2a2a2a');a.equal(callbacks,1);console.log('recovered');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'recovered\n');assert.equal(calls,2);
});

test('randomFill callback exceptions and rejected callback promises fail the invocation',async()=>{
  for(const callback of [`()=>{throw new Error('random callback failure');}`,`async()=>{await Promise.resolve();throw new Error('random callback failure');}`]){
    const result=await run(`require('crypto').randomFill(Buffer.alloc(1),${callback});`);
    assert.equal(result.exitCode,1);assert.match(result.stderr,/random callback failure/);
  }
});

test('randomFill cannot hide an invocation crypto budget failure in its callback',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;return view;});
  const result=await run(`require('crypto').randomFill(new Uint8Array(9),()=>{});`,{limits:{fileBytes:8}});
  assert.equal(result.exitCode,1);assert.match(result.stderr,/crypto limit exceeded/);assert.equal(calls,0);
});

test('randomFill preserves filled backing bytes when the caller immediately transfers its ArrayBuffer',async t=>{
  t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{view.fill(0x5a);return view;});
  const result=await run(`
    const a=require('assert/strict'),bytes=new Uint8Array(10);let invoked=false;
    const done=new Promise((resolve,reject)=>require('crypto').randomFill(bytes,(error,value)=>{invoked=true;if(error)return reject(error);a.equal(value,bytes);a.equal(value.byteLength,0);resolve();}));
    const transferred=structuredClone(bytes,{transfer:[bytes.buffer]});a.equal(invoked,false);await done;
    a.equal(transferred.length,10);a.ok(transferred.every(n=>n===90));console.log('transferred random bytes');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'transferred random bytes\n');
});
