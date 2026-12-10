import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function run(source:string){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand().execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,stdin:toByteSource(''),
      stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });return {...result,stdout,stderr};
  }finally{await fs.destroy();}
}

test('util.promisify preserves receivers, callback values, errors and virtual filesystem calls',async()=>{
  const result=await run(`
    import {promisify} from 'node:util';const a=require('assert/strict'),fs=require('fs');a.equal(promisify,require('util').promisify);
    const owner={base:40,calculate(value,callback){setImmediate(()=>callback(null,this.base+value,'ignored'));}};
    a.equal(await promisify(owner.calculate).call(owner,2),42);
    const receiver=promisify(function(done){'use strict';done(null,this);});
    for(const value of [undefined,null,1,'text',false])a.equal(await receiver.call(value),value);
    a.equal(await receiver(),undefined);
    a.equal(await promisify(callback=>callback())(),undefined);
    a.equal(await promisify(callback=>{callback(null,1);callback(new Error('late'));throw new Error('after callback');})(),1);
    const reason=new Error('callback failure');
    for(const fn of [callback=>callback(reason),()=>{throw reason;}]){
      try{await promisify(fn)();throw new Error('error swallowed');}catch(error){a.equal(error,reason);}
    }
    a.equal(await promisify(callback=>callback(0,'falsy error'))(),'falsy error');
    await promisify(fs.writeFile)('/data','café 😀');a.equal((await promisify(fs.readFile)('/data')).toString(),'café 😀');
    try{await promisify(fs.readFile)('/missing');throw new Error('missing file accepted');}catch(error){a.equal(error.code,'ENOENT');}
    console.log('callbacks and virtual files');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'callbacks and virtual files\n');
});

test('util.promisify uses the shared custom symbol and preserves function property descriptors',async()=>{
  const result=await run(`
    const {promisify}=require('util'),a=require('assert/strict'),custom=Symbol.for('nodejs.util.promisify.custom');a.equal(promisify.custom,custom);
    function callback(first,second,done){done(null,first+second);}
    const prototype=Object.create(Function.prototype),key=Symbol('metadata');Object.setPrototypeOf(callback,prototype);
    Object.defineProperty(callback,'extra',{get(){return this===wrapped;},enumerable:false,configurable:true});callback[key]=42;
    const wrapped=promisify(callback);a.equal(wrapped.name,callback.name);a.equal(wrapped.length,callback.length);a.equal(Object.getPrototypeOf(wrapped),prototype);
    a.equal(wrapped.prototype,callback.prototype);a.equal(wrapped.extra,true);a.equal(wrapped[key],42);a.equal(await wrapped(20,22),42);a.equal(promisify(wrapped),wrapped);
    const descriptor=Object.getOwnPropertyDescriptor(wrapped,custom);a.equal(descriptor.value,wrapped);a.equal(descriptor.writable,false);a.equal(descriptor.enumerable,false);a.equal(descriptor.configurable,true);
    const replacement=function(){return Promise.resolve(this.answer);};callback[custom]=replacement;
    a.equal(promisify(callback),replacement);a.equal(promisify(replacement),replacement);a.equal(await promisify(callback).call({answer:42}),42);
    Object.defineProperty(promisify,'custom',{value:Symbol('replaced')});a.equal(promisify(callback),replacement);
    a.equal(Object.getOwnPropertyDescriptor(promisify,'custom').enumerable,false);console.log('custom hook and descriptors');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'custom hook and descriptors\n');
});

test('util.promisify rejects invalid originals and truthy non-function custom hooks synchronously',async()=>{
  const result=await run(`
    const {promisify}=require('util'),a=require('assert/strict');
    for(const value of [undefined,null,42,{},[],true,'function']){
      let caught=false;try{promisify(value);}catch(error){a.equal(error.name,'TypeError');a.equal(error.code,'ERR_INVALID_ARG_TYPE');caught=true;}a.ok(caught);
    }
    for(const value of [true,42,{},[],Promise.resolve(42)]){
      const original=callback=>callback(null,42);original[promisify.custom]=value;
      let caught=false;try{promisify(original);}catch(error){a.equal(error.name,'TypeError');a.equal(error.code,'ERR_INVALID_ARG_TYPE');caught=true;}a.ok(caught);
    }
    for(const value of [undefined,null,false,0,'']){const original=callback=>callback(null,42);original[promisify.custom]=value;a.equal(await promisify(original)(),42);}
    const failure=new Error('custom getter');const original=()=>{};Object.defineProperty(original,promisify.custom,{get(){throw failure;}});
    try{promisify(original);throw new Error('getter failure lost');}catch(error){a.equal(error,failure);}
    console.log('validation');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'validation\n');
});
