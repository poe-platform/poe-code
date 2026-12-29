import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createMemoryFuseFileSystem, toByteSource } from '@poe-code/safe-fs/core';
import { createNodeCommand, type NodeCommandsOptions } from './index.js';

async function run(source: string, options?: NodeCommandsOptions) {
  const fs = createMemoryFuseFileSystem(); let stdout = '', stderr = '';
  try {
    const result = await createNodeCommand(options).execute({
      command: 'node', args: ['--input-type=module', '-e', source], fs, cwd: '/', env: {},
      signal: new AbortController().signal, stdin: toByteSource(''),
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { ...result, stdout, stderr };
  } finally { await fs.destroy(); }
}

test('crypto exposes AES, password derivation and asymmetric signatures with Node byte results', async () => {
  const result = await run(`
    const c = require('node:crypto'), a = require('assert/strict');
    const key = Buffer.alloc(16), iv = Buffer.alloc(16);
    const cipher = c.createCipheriv('aes-128-cbc', key, iv);
    const encrypted = Buffer.concat([cipher.update('hello'), cipher.final()]);
    a.equal(encrypted.toString('hex'), '9834ed518cbc8fbe9af3c6ecb75eb8c0');
    const decipher = c.createDecipheriv('aes-128-cbc', key, iv);
    a.equal(Buffer.concat([decipher.update(encrypted), decipher.final()]).toString(), 'hello');
    a.equal(c.pbkdf2Sync('password', 'salt', 1, 20, 'sha1').toString('hex'), '0c60c80f961f0e71f3a9b524af6012062fe037a6');
    a.equal(c.scryptSync('', '', 16, {N:16,r:1,p:1}).toString('hex'), '77d6576238657b203b19ca42c18a0497');
    const {privateKey, publicKey} = c.generateKeyPairSync('ec', {namedCurve:'prime256v1'});
    a.ok(privateKey.export({type:'pkcs8',format:'pem'}).startsWith('-----BEGIN PRIVATE KEY-----'));
    const message=Buffer.from('message');
    const signer = c.createSign('sha256').update(message);message.fill(0);
    a.equal(c.createVerify('sha256').update('message').verify(publicKey, signer.sign(privateKey)), true);
    a.equal(c.createHash('sha256').update('abc').digest('hex'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    console.log('crypto ok');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'crypto ok\n');
});

test('Web Crypto imports nonextractable keys, encrypts bytes and derives bits', async () => {
  const result = await run(`
    const a = require('assert/strict'), s = require('crypto').webcrypto.subtle;
    a.equal(s, crypto.subtle);
    a.equal(Buffer.from(await s.digest('SHA-256', new TextEncoder().encode('abc'))).toString('hex'), 'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    const key = await s.importKey('raw', new Uint8Array(16), 'AES-GCM', false, ['encrypt','decrypt']);
    const encrypted = await s.encrypt({name:'AES-GCM',iv:new Uint8Array(12)},key,new Uint8Array(16));
    a.equal(Buffer.from(encrypted).toString('hex'), '0388dace60b6a392f328c2b971b2fe78ab6e47d42cec13bdf53a67b21257bddf');
    a.equal(Buffer.from(await s.decrypt({name:'AES-GCM',iv:new Uint8Array(12)},key,encrypted)).toString('hex'), '00'.repeat(16));
    try { await s.exportKey('raw', key); throw new Error('exported private material'); } catch (error) { a.ok(['InvalidAccessError', 'InvalidAccessException'].includes(error.name)); }
    const password = await s.importKey('raw', new TextEncoder().encode('password'), 'PBKDF2', false, ['deriveBits']);
    a.equal(Buffer.from(await s.deriveBits({name:'PBKDF2',salt:new TextEncoder().encode('salt'),iterations:1,hash:'SHA-1'},password,160)).toString('hex'), '0c60c80f961f0e71f3a9b524af6012062fe037a6');
    console.log('subtle ok');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'subtle ok\n');
});

test('zlib supports dictionaries, window bits, strategies and Brotli buffer/callback/stream entry points', async () => {
  const result = await run(`
    const z = require('zlib'), a = require('assert/strict');
    const input = Buffer.from('hello hello hello'), dictionary = Buffer.from('hello ');
    for (const strategy of [0,1,2,3,4]) {
      const compressed = z.deflateSync(input, {dictionary,windowBits:9,strategy});
      a.equal(z.inflateSync(compressed, {dictionary,windowBits:9}).toString(), input.toString());
    }
    a.equal(z.brotliDecompressSync(Buffer.from('GxAA+I2Ubt5EVYaWbCBvAU8cYBw=','base64')).toString(),input.toString());
    a.equal(z.inflateSync(Buffer.from('GDgIYQI1y0jNyclXyEjNyclXyEjNyckHADouBn0=','base64'),{dictionary,windowBits:9}).toString(),input.toString());
    const compressed = z.brotliCompressSync(input);
    a.equal(z.brotliDecompressSync(compressed).toString(), input.toString());
    const larger = Buffer.alloc(150000, 65);
    a.deepEqual(z.brotliDecompressSync(z.brotliCompressSync(larger, {params:{[z.constants.BROTLI_PARAM_QUALITY]:1}})), larger);
    await new Promise((resolve,reject) => z.brotliDecompress(compressed,(error,bytes)=>{if(error)return reject(error);a.equal(bytes.toString(),input.toString());resolve();}));
    const encoder = z.createBrotliCompress(), decoder = z.createBrotliDecompress(), chunks = [];
    decoder.on('data', chunk => chunks.push(chunk));
    const done = new Promise((resolve,reject) => {decoder.on('end',resolve);decoder.on('error',reject);encoder.on('error',reject);});
    encoder.pipe(decoder);encoder.write(input.subarray(0,5));encoder.end(input.subarray(5));await done;
    a.equal(Buffer.concat(chunks).toString(),input.toString());
    a.equal(z.gunzipSync(z.gzipSync('neighbor')).toString(),'neighbor');
    console.log('zlib ok');
  `);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, 'zlib ok\n');
});

test('authenticated encryption, signatures and KDF callbacks preserve rejection and byte semantics', async () => {
  const result = await run(`
    const c=require('crypto'),a=require('assert/strict');
    const cipher=c.createCipheriv('aes-128-gcm',Buffer.alloc(16),Buffer.alloc(12));
    const encrypted=Buffer.concat([cipher.update(Buffer.alloc(16)),cipher.final()]);
    a.equal(encrypted.toString('hex'),'0388dace60b6a392f328c2b971b2fe78');
    a.equal(cipher.getAuthTag().toString('hex'),'ab6e47d42cec13bdf53a67b21257bddf');
    const bad=c.createDecipheriv('aes-128-gcm',Buffer.alloc(16),Buffer.alloc(12));bad.setAuthTag(Buffer.alloc(16));bad.update(encrypted);
    let rejected=false;try{bad.final();}catch{rejected=true;}a.equal(rejected,true);
    const pair=await new Promise((resolve,reject)=>c.generateKeyPair('ed25519',{},(error,publicKey,privateKey)=>error?reject(error):resolve({publicKey,privateKey})));
    const signature=c.sign(null,Buffer.from('message'),pair.privateKey);
    a.equal(c.verify(null,Buffer.from('message'),pair.publicKey,signature),true);
    a.equal(c.verify(null,Buffer.from('modified'),pair.publicKey,signature),false);
    const derived=await new Promise((resolve,reject)=>c.scrypt('', '',16,{N:16,r:1,p:1},(error,bytes)=>error?reject(error):resolve(bytes)));
    a.equal(derived.toString('hex'),'77d6576238657b203b19ca42c18a0497');
    const key=c.hkdfSync('sha256',Buffer.alloc(22,11),Buffer.from('000102030405060708090a0b0c','hex'),Buffer.from('f0f1f2f3f4f5f6f7f8f9','hex'),42);
    a.equal(key instanceof ArrayBuffer,true);
    a.equal(Buffer.from(key).toString('hex'),'3cb25f25faacd57a90434f64d0362f2a2d2d0a90cf1a5a4c5db02d56ecc4c5bf34007208d5b887185865');
    console.log('verified');
  `);
  assert.equal(result.exitCode,0,result.stderr);
  assert.equal(result.stdout,'verified\n');
});

test('Web Crypto cannot forge keys, export private material, or hide invocation budgets', async () => {
  const result=await run(`
    const a=require('assert/strict'),s=crypto.subtle;
    const key=await s.generateKey({name:'AES-GCM',length:128},false,['encrypt']);
    a.equal(key instanceof CryptoKey,true);a.equal(key.type,'secret');a.equal(key.extractable,false);
    try{await s.encrypt({name:'AES-GCM',iv:new Uint8Array(12)},{type:'secret',algorithm:{name:'AES-GCM'},key:1},new Uint8Array(1));throw new Error('forged key');}catch(error){a.equal(error instanceof TypeError,true);}
    try{await s.exportKey('raw',key);throw new Error('exported key');}catch(error){a.ok(['InvalidAccessError','InvalidAccessException'].includes(error.name));}
    const buffer=new Uint8Array([9,97,98,99,9]);
    a.equal(Buffer.from(await s.digest('SHA-256',buffer.subarray(1,4))).toString('hex'),'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    console.log('isolated');
  `);
  assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,'isolated\n');
  const bounded=await run(`try{const key=await crypto.subtle.importKey('raw',new Uint8Array(1),'PBKDF2',false,['deriveBits']);await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new Uint8Array(1),iterations:1},key,129*8);}catch{}`,{limits:{fileBytes:128}});
  assert.equal(bounded.exitCode,1);assert.match(bounded.stderr,/crypto limit exceeded/);
  const work=await run(`try{const key=await crypto.subtle.importKey('raw',new Uint8Array(1),'PBKDF2',false,['deriveBits']);await crypto.subtle.deriveBits({name:'PBKDF2',hash:'SHA-256',salt:new Uint8Array(1),iterations:1000001},key,8);}catch{}`,{limits:{operations:1000}});
  assert.equal(work.exitCode,1);assert.match(work.stderr,/crypto work limit exceeded/);
});

test('extended codecs validate options and enforce output limits in buffer and stream APIs', async () => {
  const result=await run(`
    const z=require('zlib'),a=require('assert/strict');
    for(const options of [{windowBits:7},{strategy:5},{dictionary:'invalid'},{params:{1:12}}]) {
      let failed=false;try{z.brotliCompressSync('input',options);}catch{failed=true;}a.equal(failed,true);
    }
    const input=Buffer.alloc(4096),compressed=z.brotliCompressSync(input,{params:{[z.constants.BROTLI_PARAM_QUALITY]:1}});
    try{z.brotliDecompressSync(compressed,{maxOutputLength:100});throw new Error('ignored limit');}catch(error){a.equal(error.code,'ERR_BUFFER_TOO_LARGE');}
    const dictionary=Buffer.from('hello '),encoded=z.deflateSync('hello hello',{dictionary,windowBits:9,strategy:z.constants.Z_RLE});
    try{z.inflateSync(encoded);throw new Error('ignored dictionary');}catch(error){a.ok(error.code);}
    const chunks=[],decoder=z.createInflate({dictionary,windowBits:9});decoder.on('data',chunk=>chunks.push(chunk));
    const done=new Promise((resolve,reject)=>{decoder.on('end',resolve);decoder.on('error',reject);});
    decoder.write(encoded.subarray(0,3));decoder.end(encoded.subarray(3));await done;
    a.equal(Buffer.concat(chunks).toString(),'hello hello');console.log(compressed.toString('base64'));
  `);
  assert.equal(result.exitCode,0,result.stderr);
  for(const stream of [false,true]) {
    const source=`const z=require('zlib'),bytes=Buffer.from(${JSON.stringify(result.stdout.trim())},'base64');`+(stream
      ? `const decoder=z.createBrotliDecompress();decoder.on('error',()=>{});decoder.resume();decoder.end(bytes);`
      : `try{z.brotliDecompressSync(bytes);}catch{}`);
    const limited=await run(source,{limits:{fileBytes:128}});
    assert.equal(limited.exitCode,1);assert.match(limited.stderr,/compression limit exceeded/);
  }
});

test('cancellation stops waiting for native crypto without exposing a late result', async context => {
  let entered!: () => void;
  const started = new Promise<void>(resolve => { entered = resolve; });
  context.mock.method(globalThis.crypto.subtle,'digest',() => { entered(); return new Promise<ArrayBuffer>(() => {}); });
  const fs=createMemoryFuseFileSystem(),controller=new AbortController();let stdout='',stderr='';
  try {
    const pending=createNodeCommand().execute({command:'node',args:['-e',`crypto.subtle.digest('SHA-256',new Uint8Array(1)).then(()=>console.log('late'));`],fs,cwd:'/',env:{},signal:controller.signal,
      stdin:toByteSource(''),stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
    await started;controller.abort(new Error('cancel native crypto'));
    await assert.rejects(async()=>{await pending;},/cancel native crypto/);
    assert.equal(stdout,'');assert.equal(stderr,'');
  } finally {await fs.destroy();}
});
