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

test('variable-width Buffer integers encode the recovered 24-bit PCM and FLAC fields',async()=>{
  const result=await run(`
    const assert=require('node:assert/strict');
    const samples=[-524288,-1,0,1,524287,12345],payload=Buffer.alloc(18);
    samples.forEach((value,index)=>assert.equal(payload.writeIntLE(value*16,index*3,3),index*3+3));
    assert.equal(payload.toString('hex'),'000080f0ffff000000100000f0ff7f900303');
    assert.deepEqual(samples.map((_,index)=>payload.readIntLE(index*3,3)/16),samples);
    const header=Buffer.from('66000123ff','hex');
    assert.equal(header.readUIntBE(1,3),291);
    const storage=Buffer.alloc(8,127),view=storage.subarray(1,7);
    assert.equal(view.writeUIntBE(0x010203040506,0,6),6);
    assert.equal(storage.toString('hex'),'7f0102030405067f');
    assert.equal(view.readUIntBE(0,6),0x010203040506);
    assert.equal(view.readUIntLE(0,6),0x060504030201);
    console.log('binary fields passed');
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'binary fields passed\n');
});

test('variable-width Buffer integer bounds, aliases and signed values stay within the selected view',async()=>{
  const result=await run(`
    const assert=require('node:assert/strict');
    for(const endian of ['LE','BE']) {
      assert.equal(Buffer.prototype['readUint'+endian],Buffer.prototype['readUInt'+endian]);
      assert.equal(Buffer.prototype['writeUint'+endian],Buffer.prototype['writeUInt'+endian]);
      for(const [width,min,max] of [[1,-128,127],[2,-32768,32767],[3,-8388608,8388607],[4,-2147483648,2147483647],[5,-549755813888,549755813887],[6,-140737488355328,140737488355327]]) {
        const bytes=Buffer.alloc(width);
        for(const value of [min,-1,0,max]) {
          bytes['writeInt'+endian](value,0,width);
          assert.equal(bytes['readInt'+endian](0,width),value);
        }
        bytes['writeUInt'+endian](max*2+1,0,width);
        assert.equal(bytes.toString('hex'),'ff'.repeat(width));
        assert.equal(bytes['readUInt'+endian](0,width),max*2+1);
        for(const value of [min-1,max+1]) assert.throws(()=>bytes['writeInt'+endian](value,0,width),{code:'ERR_OUT_OF_RANGE'});
        for(const value of [-1,max*2+2]) assert.throws(()=>bytes['writeUInt'+endian](value,0,width),{code:'ERR_OUT_OF_RANGE'});
        assert.equal(bytes.toString('hex'),'ff'.repeat(width));
      }
    }
    const bytes=Buffer.alloc(3,127);
    for(const name of ['UIntLE','UIntBE','IntLE','IntBE']) {
      for(const [offset,width,code] of [[undefined,3,'ERR_INVALID_ARG_TYPE'],['0',3,'ERR_INVALID_ARG_TYPE'],[0,undefined,'ERR_INVALID_ARG_TYPE'],[0,'3','ERR_INVALID_ARG_TYPE'],[0,0,'ERR_OUT_OF_RANGE'],[0,7,'ERR_OUT_OF_RANGE'],[0,1.5,'ERR_OUT_OF_RANGE'],[-1,3,'ERR_OUT_OF_RANGE'],[1,3,'ERR_OUT_OF_RANGE'],[0,4,'ERR_BUFFER_OUT_OF_BOUNDS']]) {
        assert.throws(()=>bytes['read'+name](offset,width),{code});
        assert.throws(()=>bytes['write'+name](42,offset,width),{code});
        assert.equal(bytes.toString('hex'),'7f7f7f');
      }
    }
    bytes.writeIntLE(-1.9,0,3);assert.equal(bytes.toString('hex'),'ffffff');
    bytes.writeIntLE(-0.9,0,3);assert.equal(bytes.toString('hex'),'000000');
    bytes.writeUIntBE('42',0,3);assert.equal(bytes.toString('hex'),'00002a');
    bytes.writeIntLE(NaN,0,3);assert.equal(bytes.toString('hex'),'000000');
    const wide=Buffer.alloc(6);
    wide.writeIntLE(-0.5,0,6);assert.equal(wide.toString('hex'),'00000000ffff');
    wide.writeIntBE(-0.5,0,6);assert.equal(wide.toString('hex'),'ffff00000000');
    wide.writeIntLE(-(2**33)-0.5,0,6);assert.equal(wide.toString('hex'),'00000000fdff');
    wide.fill(0);wide.writeIntLE(-0.5,0,5);assert.equal(wide.toString('hex'),'00000000ff00');
    console.log('integer bounds passed');
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'integer bounds passed\n');
});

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
