import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync, deflateRawSync, inflateRawSync } from 'node:zlib';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source:string,options?:NodeCommandsOptions){
  const fs=createMemoryFuseFileSystem();let stdout='',stderr='';
  try{
    const result=await createNodeCommand(options).execute({
      command:'node',args:['--input-type=module','-e',source],fs,cwd:'/',env:{},signal:new AbortController().signal,
      stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},
      stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}},
    });
    return {...result,stdout,stderr};
  }finally{await fs.destroy();}
}

test('DeflateRaw subclasses incrementally compress streams for native Node decoding',async()=>{
  const result=await run(`
    import {DeflateRaw} from 'node:zlib';
    const {Readable,Writable}=require('stream');
    class Counted extends DeflateRaw {
      constructor(){super({level:9});this.total=0;}
      _transform(chunk,encoding,callback){this.total+=chunk.length;super._transform(chunk,encoding,callback);}
    }
    const data=Buffer.alloc(150000);for(let i=0;i<data.length;i++)data[i]=i%251;
    const compressed=[],encoder=new Counted();
    await require('stream/promises').pipeline(Readable.from([data.subarray(0,37),data.subarray(37,90000),data.subarray(90000)]),encoder,new Writable({write(chunk,encoding,callback){compressed.push(chunk);callback();}}));
    if(encoder.total!==data.length)throw new Error('subclass lost input');
    console.log(Buffer.concat(compressed).toString('base64'));
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.deepEqual(inflateRawSync(Buffer.from(result.stdout.trim(),'base64')),Buffer.from(Uint8Array.from({length:150000},(_,i)=>i%251)));
});

test('streaming gunzip accepts concatenated members split across compressed chunk boundaries',async()=>{
  const encoded=Buffer.concat([gzipSync('café '),gzipSync('😀'),Buffer.alloc(2)]).toString('base64');
  const result=await run(`
    const {createGunzip,createUnzip}=require('node:zlib'),{Readable}=require('stream');
    const bytes=Buffer.from(${JSON.stringify(encoded)},'base64');
    for(const create of [createGunzip,createUnzip]){
      const chunks=[];for(let i=0;i<bytes.length;i+=3)chunks.push(bytes.subarray(i,i+3));
      const decoded=[];for await(const chunk of Readable.from(chunks).pipe(create({chunkSize:64})))decoded.push(chunk);
      console.log(Buffer.concat(decoded).toString());
    }
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'café 😀\ncafé 😀\n');
});

test('decompression stops pulling output when the downstream consumer applies backpressure',async()=>{
  const encoded=gzipSync(Buffer.alloc(100000,42)).toString('base64');
  const result=await run(`
    const {Readable,Writable}=require('stream'),{createGunzip}=require('zlib');
    const decoder=createGunzip({chunkSize:1024,readableHighWaterMark:1024});
    let first,release,bytes=0,paused=true;const started=new Promise(resolve=>first=resolve);
    const output=new Writable({highWaterMark:1,write(chunk,encoding,callback){
      for(const byte of chunk)if(byte!==42)throw new Error('corrupt decompressed byte');
      bytes+=chunk.length;
      if(paused){release=callback;first();}else callback();
    }});
    const done=require('stream/promises').pipeline(Readable.from([Buffer.from(${JSON.stringify(encoded)},'base64')]),decoder,output);
    await started;await new Promise(resolve=>setImmediate(resolve));
    if(bytes!==1024 || decoder.readableLength>2048)throw new Error('decompressor ignored backpressure');
    paused=false;release();await done;console.log(bytes);
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'100000\n');
});

test('streaming codec errors propagate through pipelines and later streams can recover',async()=>{
  const truncated=gzipSync('complete').subarray(0,-3).toString('base64');
  const result=await run(`
    const zlib=require('zlib'),{Readable,Writable}=require('stream'),{pipeline}=require('stream/promises');
    for(const bytes of [Buffer.from('invalid'),Buffer.from(${JSON.stringify(truncated)},'base64')]){
      try{await pipeline(Readable.from([bytes]),zlib.createGunzip(),new Writable({write(chunk,encoding,callback){callback();}}));throw new Error('accepted invalid stream');}
      catch(error){console.log(error.code);}
    }
    const chunks=[];await pipeline(Readable.from(['recovered']),zlib.createDeflate(),zlib.createInflate(),new Writable({write(chunk,encoding,callback){chunks.push(chunk);callback();}}));
    console.log(Buffer.concat(chunks).toString());
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'Z_DATA_ERROR\nZ_BUF_ERROR\nrecovered\n');
});

test('a guest abort destroys a streaming codec and preserves the cancellation reason',async()=>{
  const encoded=gzipSync(Buffer.alloc(10000)).toString('base64');
  const result=await run(`
    const {Readable,Writable}=require('stream'),{pipeline}=require('stream/promises');
    const controller=new AbortController(),reason=new Error('stop decoding');
    const decoder=require('zlib').createGunzip({signal:controller.signal,chunkSize:64});
    try{
      await pipeline(Readable.from([Buffer.from(${JSON.stringify(encoded)},'base64')]),decoder,new Writable({write(chunk,encoding,callback){controller.abort(reason);callback();}}));
      throw new Error('abort ignored');
    }catch(error){console.log(error.name,error.cause===reason,decoder.destroyed);}
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'AbortError true true\n');
});

test('streaming codec expansion limits remain fatal after a caught pipeline error',async()=>{
  const encoded=gzipSync(Buffer.alloc(4096)).toString('base64');
  const result=await run(`
    const {Readable,Writable}=require('stream');
    try{await require('stream/promises').pipeline(Readable.from([Buffer.from(${JSON.stringify(encoded)},'base64')]),require('zlib').createGunzip(),new Writable({write(chunk,encoding,callback){callback();}}));}catch{}
  `,{limits:{fileBytes:128}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/compression limit exceeded/);
});

test('empty streaming encoders finish valid compressed streams',async()=>{
  const result=await run(`
    const zlib=require('zlib'),{Readable,Writable}=require('stream'),{pipeline}=require('stream/promises');
    for(const [encode,decode] of [[zlib.createDeflate,zlib.createInflate],[zlib.createDeflateRaw,zlib.createInflateRaw],[zlib.createGzip,zlib.createGunzip]]){
      let bytes=0;await pipeline(Readable.from([]),encode(),decode(),new Writable({write(chunk,encoding,callback){bytes+=chunk.length;callback();}}));console.log(bytes);
    }
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'0\n0\n0\n');
});

test('raw inflater completion tolerates later trailing input and the final empty flush',async()=>{
  const encoded=deflateRawSync('complete').toString('base64');
  const result=await run(`
    const {Readable,Writable}=require('stream');let text='';
    await require('stream/promises').pipeline(Readable.from([Buffer.from(${JSON.stringify(encoded)},'base64'),Buffer.from('trailing')]),require('zlib').createInflateRaw(),new Writable({write(chunk,encoding,callback){text+=chunk;callback();}}));
    console.log(text);
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'complete\n');
});

test('destroying a paused decompressor settles its pending write callback with the original error',async()=>{
  const encoded=gzipSync(Buffer.alloc(10000)).toString('base64');
  const result=await run(`
    const decoder=require('zlib').createGunzip({chunkSize:64,readableHighWaterMark:64}),reason=new Error('destroy paused decoder');
    const done=require('stream/promises').finished(decoder).catch(error=>error);
    const ready=new Promise(resolve=>decoder.once('readable',resolve));
    const written=new Promise(resolve=>decoder.write(Buffer.from(${JSON.stringify(encoded)},'base64'),resolve));
    await ready;decoder.destroy(reason);console.log((await written)===reason,(await done)===reason);
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'true true\n');
});

test('streaming compression counts input bytes cumulatively across chunks',async()=>{
  const result=await run(`
    const {Readable,Writable}=require('stream');
    try{await require('stream/promises').pipeline(Readable.from([Buffer.alloc(40),Buffer.alloc(40)]),require('zlib').createGzip(),new Writable({write(chunk,encoding,callback){callback();}}));}catch{}
  `,{limits:{fileBytes:64}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/compression limit exceeded/);
});

test('streaming compression refuses unsupported options and already aborted streams settle',async()=>{
  const result=await run(`
    const {createGzip}=require('zlib');
    for(const options of [{objectMode:true},{dictionary:Buffer.from('x')},{autoDestroy:false},{chunkSize:1},{level:10},{flush:2}]){
      let failed=false;try{createGzip(options);}catch(error){failed=true;}
      if(!failed)throw new Error('unsupported stream options accepted');
    }
    const controller=new AbortController(),reason=new Error('already aborted');controller.abort(reason);
    const stream=createGzip({signal:controller.signal});
    try{await require('stream/promises').finished(stream);throw new Error('abort ignored');}catch(error){console.log(error.name,error.cause===reason);}
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'AbortError true\n');
});
