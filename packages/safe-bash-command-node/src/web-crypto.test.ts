import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source:string,options?:NodeCommandsOptions){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try {
    const result=await createNodeCommand(options).execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });return {...result,stdout,stderr};
  } finally {await fs.destroy();}
}

test('Web Crypto fills integer views in place with host randomness and shares the Node crypto entry',async t=>{
  let calls=0;
  t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;view.fill(0x5a);return view;});
  t.mock.method(globalThis.crypto,'randomUUID',()=>'00112233-4455-4677-8899-aabbccddeeff');
  const result=await run(`
    import {getRandomValues,webcrypto} from 'node:crypto';const a=require('assert/strict');a.equal(webcrypto,globalThis.crypto);
    for(const Constructor of [Int8Array,Uint8Array,Uint8ClampedArray,Int16Array,Uint16Array,Int32Array,Uint32Array,BigInt64Array,BigUint64Array]){
      const backing=new Uint8Array(32).fill(7),view=new Constructor(backing.buffer,8,2);
      a.equal(crypto.getRandomValues(view),view);a.ok(backing.subarray(0,8).every(value=>value===7));
      a.ok(backing.subarray(8,8+view.byteLength).every(value=>value===0x5a));a.ok(backing.subarray(8+view.byteLength).every(value=>value===7));
    }
    const bytes=Buffer.alloc(3);a.equal(getRandomValues(bytes),bytes);a.equal(bytes.toString('hex'),'5a5a5a');
    console.log(crypto.randomUUID(),require('crypto').randomUUID());
    a.equal(typeof crypto.subtle.digest,'function');a.equal(crypto.getRandomValues.constructor('return typeof __host')(),'undefined');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(calls,10);
  assert.equal(result.stdout,'00112233-4455-4677-8899-aabbccddeeff 00112233-4455-4677-8899-aabbccddeeff\n');
});

test('Web Crypto enforces integer views, byte quotas and method receivers before requesting randomness',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;return view;});
  const result=await run(`
    const a=require('assert/strict');
    for(const value of [null,undefined,[],{},new ArrayBuffer(1),new DataView(new ArrayBuffer(1)),new Float32Array(1),new Float64Array(1),new Proxy(new Uint8Array(1),{})]){
      try{crypto.getRandomValues(value);throw new Error('accepted invalid view');}catch(error){a.equal(error.name,'TypeMismatchError');a.equal(error.code,17);}
    }
    for(const view of [new Uint8Array(65537),new Uint32Array(16385)]){
      try{crypto.getRandomValues(view);throw new Error('accepted oversized request');}catch(error){a.equal(error.name,'QuotaExceededError');a.equal(error.code,22);}
    }
    for(const method of ['getRandomValues','randomUUID']){
      try{crypto[method].call({},new Uint8Array(1));throw new Error('accepted receiver');}catch(error){a.ok(error instanceof TypeError);a.equal(error.code,'ERR_INVALID_THIS');}
    }
    const empty=new Uint8Array(0);a.equal(crypto.getRandomValues(empty),empty);
    const full=new Uint8Array(65536);a.equal(crypto.getRandomValues(full),full);console.log('validated');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'validated\n');assert.equal(calls,1);
});

test('Web Crypto randomness obeys the invocation crypto budget even when the guest catches the error',async t=>{
  let calls=0;t.mock.method(globalThis.crypto,'getRandomValues',(view:Uint8Array)=>{calls++;return view;});
  const result=await run(`try{crypto.getRandomValues(new Uint8Array(9));}catch{}`,{limits:{fileBytes:8}});
  assert.equal(result.exitCode,1);assert.match(result.stderr,/crypto limit exceeded/);assert.equal(calls,0);
});
