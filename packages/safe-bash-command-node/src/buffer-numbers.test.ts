// Frozen Node 22.22.0 oracle: the guest implements Node 22; newer hosts change edge cases.
import node22 from "./fixtures/buffer-numbers-node22.json" with { type: "json" };
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand } from './index.js';

async function run(source:string){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand().execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,
      stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout,stderr};
  }finally{await fs.destroy();}
}

test('fixed-width Buffer integer methods match native Node values and overflow behavior',async()=>{
  function probe(){
    const rows=[];
    for(const method of ['writeUInt8','writeInt8','writeUInt16LE','writeUInt16BE','writeInt16LE','writeInt16BE','writeUInt32LE','writeUInt32BE','writeInt32LE','writeInt32BE']){
      for(const value of [0,1,-1,127,255,32767,65535,2147483647,4294967295,4294967296,-2147483648,-2147483649,1.9,NaN,Infinity,-Infinity,null,'42',undefined]){
        const storage=Buffer.alloc(12,127),bytes=storage.subarray(2,10);
        try{
          const end=Reflect.apply(Reflect.get(bytes,method),bytes,[value,1]);
          const restored=Reflect.apply(Reflect.get(bytes,'read'+method.slice(5)),bytes,[1]);
          rows.push({method,value:String(value),end,restored,hex:storage.toString('hex')});
        }catch(error){const failure=error as Error&{code?:string};rows.push({method,value:String(value),name:failure.name,code:failure.code,hex:storage.toString('hex')});}
      }
    }
    return rows;
  }
  const result=await run(`console.log(JSON.stringify((${probe.toString()})()));`);
  assert.equal(result.exitCode,0,result.stderr);
  const actual=JSON.parse(result.stdout),expected=probe();
  assert.equal(actual.length,expected.length);
  for(let i=0;i<expected.length;i++)assert.deepEqual(actual[i],expected[i]);
});

test('Buffer integer offsets and undersized views match native Node errors without writes',async()=>{
  function probe(){
    const rows=[];
    for(const method of ['readUInt8','writeUInt8','readInt16BE','writeInt16BE','readUInt32LE','writeUInt32LE']){
      for(const length of [0,1,3,4,8])for(const offset of [undefined,0,1,-1,0.5,'0',null,NaN,Infinity]){
        const bytes=Buffer.alloc(length,127);
        try{
          const result=Reflect.apply(Reflect.get(bytes,method),bytes,method.startsWith('write')?[42,offset]:[offset]);
          rows.push({method,length,offset:String(offset),result,hex:bytes.toString('hex')});
        }catch(error){const failure=error as Error&{code?:string};rows.push({method,length,offset:String(offset),name:failure.name,code:failure.code,hex:bytes.toString('hex')});}
      }
    }
    return rows;
  }
  const result=await run(`console.log(JSON.stringify((${probe.toString()})()));`);
  assert.equal(result.exitCode,0,result.stderr);
  const actual=JSON.parse(result.stdout),expected=probe();
  assert.equal(actual.length,expected.length);
  for(let i=0;i<expected.length;i++)assert.deepEqual(actual[i],expected[i]);
});

test('Buffer Uint spelling aliases share the same methods and preserve shared slices',async()=>{
  const result=await run(`
    for(const suffix of ['8','16LE','16BE','32LE','32BE']){
      if(typeof Buffer.prototype['readUint'+suffix]!=='function'||Buffer.prototype['readUint'+suffix]!==Buffer.prototype['readUInt'+suffix]||Buffer.prototype['writeUint'+suffix]!==Buffer.prototype['writeUInt'+suffix])throw new Error('missing integer alias');
    }
    const bytes=Buffer.alloc(8,127),view=bytes.subarray(2,6);
    console.log(view.writeUint32LE(0x06054b50),view.readUInt32LE(),bytes.toString('hex'));
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'4 101010256 7f7f504b05067f7f\n');
});

test('floating-point Buffer methods match native Node bytes, coercions and shared-view offsets',async()=>{
  function probe(){
    const rows=[];
    for(const method of ['writeFloatLE','writeFloatBE','writeDoubleLE','writeDoubleBE']){
      for(const value of [0,-0,1.25,-1.25,Math.PI,1e200,-1e200,2**-126,2**-149,Number.MIN_VALUE,Number.MAX_VALUE,NaN,Infinity,-Infinity,null,'42.5',undefined,true,1n,Symbol('value')]){
        const storage=Buffer.alloc(16,127),bytes=storage.subarray(2,14);
        try{
          const end=Reflect.apply(Reflect.get(bytes,method),bytes,[value,1]);
          const restored=Reflect.apply(Reflect.get(bytes,'read'+method.slice(5)),bytes,[1]);
          rows.push({method,value:String(value),end,restored:String(restored),negativeZero:Object.is(restored,-0),hex:storage.toString('hex')});
        }catch(error){const failure=error as Error&{code?:string};rows.push({method,value:String(value),name:failure.name,code:failure.code ?? null,hex:storage.toString('hex')});}
      }
    }
    return rows;
  }
  const result=await run(`console.log(JSON.stringify((${probe.toString()})()));`);
  assert.equal(result.exitCode,0,result.stderr);
  const actual=JSON.parse(result.stdout),expected=node22;
  assert.equal(actual.length,expected.length);
  for(let i=0;i<expected.length;i++)assert.deepEqual(actual[i],expected[i]);
});

test('floating-point Buffer offsets and short views match native Node errors without writes',async()=>{
  function probe(){
    const rows=[];
    for(const method of ['readFloatLE','writeFloatLE','readFloatBE','writeFloatBE','readDoubleLE','writeDoubleLE','readDoubleBE','writeDoubleBE']){
      for(const length of [0,3,4,7,8,12])for(const offset of [undefined,0,1,-1,0.5,'0',null,NaN,Infinity]){
        const bytes=Buffer.alloc(length,127);
        try{
          const result=Reflect.apply(Reflect.get(bytes,method),bytes,method.startsWith('write')?[42.5,offset]:[offset]);
          rows.push({method,length,offset:String(offset),result:String(result),hex:bytes.toString('hex')});
        }catch(error){const failure=error as Error&{code?:string};rows.push({method,length,offset:String(offset),name:failure.name,code:failure.code,hex:bytes.toString('hex')});}
      }
    }
    return rows;
  }
  const result=await run(`console.log(JSON.stringify((${probe.toString()})()));`);
  assert.equal(result.exitCode,0,result.stderr);
  const actual=JSON.parse(result.stdout),expected=probe();
  assert.equal(actual.length,expected.length);
  for(let i=0;i<expected.length;i++)assert.deepEqual(actual[i],expected[i]);
});
