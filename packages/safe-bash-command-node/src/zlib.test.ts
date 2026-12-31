import assert from 'node:assert/strict';
import { test } from 'node:test';
import { gzipSync, gunzipSync, deflateSync, inflateSync, deflateRawSync, inflateRawSync } from 'node:zlib';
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

test('zlib synchronous codecs interoperate with Node across raw, zlib and gzip formats',async()=>{
  const input=Buffer.from('café 😀\0'.repeat(20000));
  for(const [encode,decode,compress,decompress] of [
    ['deflateSync','inflateSync',deflateSync,inflateSync],
    ['deflateRawSync','inflateRawSync',deflateRawSync,inflateRawSync],
    ['gzipSync','gunzipSync',gzipSync,gunzipSync],
  ] as const){
    const compressed=compress(input);
    const result=await run(`
      const zlib=require('node:zlib');
      const input=Buffer.from(${JSON.stringify(compressed.toString('base64'))},'base64');
      const decoded=zlib.${decode}(input);
      console.log(zlib.${encode}(decoded,{level:9}).toString('base64'));
    `);
    assert.equal(result.exitCode,0,result.stderr);
    assert.deepEqual(decompress(Buffer.from(result.stdout.trim(),'base64')),input);
  }
});

test('zlib accepts strings, ArrayBuffers and byte views without including neighboring bytes',async()=>{
  const result=await run(`
    import {gzipSync,gunzipSync} from 'zlib';
    const bytes=new Uint8Array([127,0,255,128,42,127]);
    for(const value of [bytes.subarray(1,5),new DataView(bytes.buffer,1,4),bytes.buffer.slice(1,5)]){
      console.log(gunzipSync(gzipSync(value)).toString('hex'));
    }
    console.log(gunzipSync(gzipSync('café 😀')).toString());
    console.log(gunzipSync(gzipSync(Buffer.alloc(0))).length);
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'00ff802a\n00ff802a\n00ff802a\ncafé 😀\n0\n');
});

test('raw and zlib recorded inputs decode with dictionaries across buffer, callback and stream APIs',async()=>{
  for(const [format,hex,options] of [
    ['Raw','c3a112260c00','{dictionary}'],
    ['','78bba6ff42a5c3a112260c00b3d30b1d','{dictionary}'],
    ['Raw','4bcc29c84854484a2d4954484fcccd4d544849cd01b213a1c200','{}'],
    ['Raw','4bcc29c84854484a2d4954484fcccd4d544849cd01b213a1c200','{windowBits:15}'],
  ]){
    const result=await run(`
      const z=require('node:zlib'),a=require('assert/strict');
      const dictionary=Buffer.from('alpha beta gamma delta shared words é界 '.repeat(4));
      const originalDictionary=Buffer.from(dictionary),input=Buffer.from('${hex}','hex');
      const options=${options},expected='alpha beta gamma delta alpha be';
      a.equal(z.inflate${format}Sync(input,options).toString(),expected);
      const decoded=await new Promise((resolve,reject)=>z.inflate${format}(input,options,(error,bytes)=>error?reject(error):resolve(bytes)));
      a.equal(decoded.toString(),expected);
      for(const size of [1,7,input.length]){
        const decoder=z.createInflate${format}(options),chunks=[];
        decoder.on('data',chunk=>chunks.push(chunk));
        const done=new Promise((resolve,reject)=>{decoder.on('end',resolve);decoder.on('error',reject);});
        for(let offset=0;offset<input.length;offset+=size)decoder.write(input.subarray(offset,offset+size));
        decoder.end();await done;
        a.equal(Buffer.concat(chunks).toString(),expected);
      }
      a.equal(input.toString('hex'),'${hex}');
      a.deepEqual(dictionary,originalDictionary);
      console.log('decoded');
    `);
    assert.equal(result.exitCode,0,`${format} ${options}: ${result.stderr}`);
    assert.equal(result.stdout,'decoded\n');
  }
});

test('gunzip reads concatenated members and unzip detects gzip versus zlib',async()=>{
  const first=gzipSync('café '),second=gzipSync('😀');
  const combined=Buffer.concat([first,second,Buffer.alloc(3)]).toString('base64');
  const wrapped=deflateSync('zlib').toString('base64');
  const result=await run(`
    const zlib=require('zlib'),combined=Buffer.from(${JSON.stringify(combined)},'base64');
    console.log(zlib.gunzipSync(combined).toString());
    console.log(zlib.unzipSync(combined).toString());
    console.log(zlib.unzipSync(Buffer.from(${JSON.stringify(wrapped)},'base64')).toString());
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'café 😀\ncafé 😀\nzlib\n');
});

test('invalid compressed data and truncated streams expose zlib error codes and allow recovery',async()=>{
  const compressed=gzipSync('complete');
  const result=await run(`
    const zlib=require('zlib');
    const operations=[()=>zlib.inflateSync(Buffer.from('bad data')),()=>zlib.gunzipSync(Buffer.from(${JSON.stringify(compressed.subarray(0,-3).toString('base64'))},'base64'))];
    for(const operation of operations){try{operation();throw new Error('invalid stream accepted');}catch(error){console.log(error.code);}}
    console.log(zlib.gunzipSync(zlib.gzipSync('recovered')).toString());
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'Z_DATA_ERROR\nZ_BUF_ERROR\nrecovered\n');
});

test('codec output caps are catchable but invocation byte budgets stay fatal',async()=>{
  const compressed=gzipSync(Buffer.alloc(4096));
  const source=`
    const zlib=require('zlib'),compressed=Buffer.from(${JSON.stringify(compressed.toString('base64'))},'base64');
    try{zlib.gunzipSync(compressed,{maxOutputLength:100});}catch(error){console.log(error.code);}
  `;
  const limited=await run(source);
  assert.equal(limited.exitCode,0,limited.stderr);
  assert.equal(limited.stdout,'ERR_BUFFER_TOO_LARGE\n');
  const fatal=await run(source.replace('{maxOutputLength:100}',''),{limits:{fileBytes:128}});
  assert.equal(fatal.exitCode,1);
  assert.match(fatal.stderr,/compression limit exceeded/);
});

test('zlib rejects unsupported options and invalid inputs rather than silently changing behavior',async()=>{
  const result=await run(`
    const zlib=require('zlib');
    for(const operation of [()=>zlib.gzipSync(null),()=>zlib.gzipSync([1,2]),()=>zlib.deflateSync('x',{level:10}),
      ()=>zlib.deflateSync('x',{dictionary:'x'}),()=>zlib.inflateSync(Buffer.alloc(0),{finishFlush:2}),
      ()=>zlib.gzipSync('x',{chunkSize:0}),()=>zlib.gzipSync('x',{maxOutputLength:-1})]){
      let failed=false;try{operation();}catch(error){failed=true;}
      if(!failed)throw new Error('invalid codec operation accepted');
    }
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.throws(()=>createNodeCommand({libraries:[{zlib:async()=>({source:'module.exports={};',names:[]})}]}),/Invalid library name/);
});

test('callback codecs run after current microtasks and support both callback signatures',async()=>{
  const result=await run(`
    const zlib=require('zlib');
    const returned=zlib.gzip('café 😀',{level:1},(error,compressed)=>{
      if(error)throw error;
      zlib.gunzip(compressed,(error,plain)=>{if(error)throw error;console.log(plain.toString());});
      console.log('compressed');
    });
    if(returned!==undefined)throw new Error('unexpected callback return');
    console.log('entry');Promise.resolve().then(()=>console.log('promise'));process.nextTick(()=>console.log('tick'));
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'entry\npromise\ntick\ncompressed\ncafé 😀\n');
});

test('callback codecs validate arguments synchronously and report codec failures asynchronously',async()=>{
  const result=await run(`
    const zlib=require('zlib');let callbacks=0;
    for(const operation of [()=>zlib.gzip('x'),()=>zlib.gzip(null,()=>callbacks++),()=>zlib.gzip('x',{level:10},()=>callbacks++)]){
      let failed=false;try{operation();}catch(error){failed=true;}
      if(!failed)throw new Error('invalid arguments accepted');
    }
    zlib.inflate(Buffer.from('invalid'),error=>{console.log(error.code,callbacks);});
    console.log('entry');
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'entry\nZ_DATA_ERROR 0\n');
});

test('callback exceptions and returned rejections fail compression invocations',async()=>{
  for(const callback of [`()=>{throw new Error('callback failed');}`,`async()=>{throw new Error('callback failed');}`]){
    const result=await run(`require('zlib').gzip('data',${callback});`);
    assert.equal(result.exitCode,1);
    assert.match(result.stderr,/callback failed/);
  }
});

test('handling a callback error cannot suppress the compression budget',async()=>{
  const compressed=gzipSync(Buffer.alloc(4096)).toString('base64');
  const result=await run(`require('zlib').gunzip(Buffer.from(${JSON.stringify(compressed)},'base64'),()=>{});`,{limits:{fileBytes:128}});
  assert.equal(result.exitCode,1);
  assert.match(result.stderr,/compression limit exceeded/);
});

// Node 22.22.0 accepts mtime without changing the gzip header or output bytes.
test('gzip ignores mtime while preserving compression settings and original bytes',async()=>{
  const result=await run(`
    const zlib=require('node:zlib'),assert=require('assert/strict');
    const input=Buffer.from('ok'),omitted=zlib.gzipSync(input);
    assert.equal(omitted.length,22);
    for(const mtime of [0,1234567890]){
      const compressed=zlib.gzipSync(input,{mtime});
      assert.equal(compressed.toString('hex'),omitted.toString('hex'));
      assert.equal(compressed.readUInt32LE(4),0);
      console.log(zlib.gunzipSync(compressed).toString());
    }
    const bytes=Buffer.from('café 😀\\0'.repeat(100));
    for(const level of [1,9]){
      const options={level,windowBits:9,strategy:zlib.constants.Z_HUFFMAN_ONLY,chunkSize:64};
      const baseline=zlib.gzipSync(bytes,options);
      const compressed=zlib.gzipSync(bytes,{...options,mtime:0});
      assert.equal(compressed.toString('hex'),baseline.toString('hex'));
      assert.equal(zlib.gunzipSync(compressed).toString('hex'),bytes.toString('hex'));
    }
    zlib.gzip(input,{mtime:0},(error,compressed)=>{
      if(error)throw error;
      assert.equal(compressed.toString('hex'),omitted.toString('hex'));
      console.log(zlib.gunzipSync(compressed).toString());
    });
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'ok\nok\nok\n');
});

test('gzip mtime does not bypass invalid inputs, compression options or output limits',async()=>{
  const result=await run(`
    const zlib=require('zlib'),assert=require('assert/strict');
    for(const input of [null,[1,2]])assert.throws(()=>zlib.gzipSync(input,{mtime:0}),TypeError);
    for(const options of [{level:10},{windowBits:8},{strategy:5},{chunkSize:0},{maxOutputLength:-1}]){
      assert.throws(()=>zlib.gzipSync('ok',{...options,mtime:0}),RangeError);
    }
    assert.throws(()=>zlib.gzipSync('ok',{mtime:0,unknown:true}),TypeError);
    assert.throws(()=>zlib.gzipSync('ok',{mtime:0,maxOutputLength:1}),{code:'ERR_BUFFER_TOO_LARGE'});
    zlib.gzip('ok',{mtime:0,maxOutputLength:1},error=>console.log(error.code));
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'ERR_BUFFER_TOO_LARGE\n');
});
