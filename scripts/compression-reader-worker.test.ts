import {crc32,deflateRawSync,deflateSync,gzipSync} from "node:zlib";
import {build} from 'esbuild';
import {Miniflare} from 'miniflare';
import {expect,it} from 'vitest';
import {workerdBundle} from './workerd-bundle.fixture.js';
import xzFixtures from '../packages/safe-bash-command-xz/tests/list-fixtures.json' with {type:'json'};

it('validates XZ listing checksums with precompiled Rust WASM', async () => {
 const bytes=Buffer.from(xzFixtures.find(fixture=>fixture.name==='blocks')!.hex,'hex');
 const bundle=await build({stdin:{contents:'export {inspectXz} from "./packages/safe-bash-command-xz/src/xz-list.ts"; export {createMemoryFuseFileSystem, writeFuseFile, resolveFusePath} from "@poe-code/safe-fs/core";',resolveDir:process.cwd()},
  bundle:true,platform:'browser',conditions:['workerd'],format:'esm',write:false,loader:{'.wasm':'copy'},outdir:'out/workerd-fixture'});
 const runtime=new Miniflare({compatibilityDate:'2026-07-01',cf:false,...workerdBundle(bundle,`
  export default {async fetch(request){
   const fs=api.createMemoryFuseFileSystem();
   await api.writeFuseFile(fs,'/data.xz',new Uint8Array(await request.arrayBuffer()));
   const sourceEntry=await api.resolveFusePath(fs,'/data.xz');
   try {
    const listing=await api.inspectXz({fs:fs,signal:new AbortController().signal},{source:'/data.xz',sourceEntry});
    return Response.json({...listing,checks:[...listing.checks]});
   } catch(error) {return new Response(error.message,{status:422});}
   finally {await sourceEntry.forget();}
  }};`)});
 try {
  const response=await runtime.dispatchFetch('https://xz.test',{method:'POST',body:bytes});
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({streams:1,blocks:3,compressed:108,uncompressed:11,padding:0,checks:[1]});
  for(const offset of [8,bytes.length-16,bytes.length-12]) {
   const corrupt=Buffer.from(bytes);corrupt[offset]!^=1;
   const rejected=await runtime.dispatchFetch('https://xz.test',{method:'POST',body:corrupt});
   expect(rejected.status).toBe(422);
   expect(await rejected.text()).toBe('Compressed data is corrupt');
  }
 } finally {await runtime.dispose();}
});

it('validates streamed gzip header and payload checksums with precompiled Rust WASM', async () => {
 const payload=Uint8Array.from({length:131073},(_,i)=>(i*197+11)&255);
 const member=gzipSync(payload);
 const header=Buffer.concat([member.subarray(0,10),Buffer.alloc(65537,120),Buffer.from([0,110,111,116,101,0])]);
 header[3]=26;
 const checksum=Buffer.alloc(2);checksum.writeUInt16LE(crc32(header)&0xffff);
 const compressed=Buffer.concat([header,checksum,member.subarray(10)]);
 const bundle=await build({stdin:{contents:'export {gunzipMembers} from "./packages/safe-bash-compression-engine/src/gunzip.ts";',resolveDir:process.cwd()},
  bundle:true,platform:'browser',conditions:['workerd'],format:'esm',write:false,loader:{'.wasm':'copy'},outdir:'out/workerd-fixture'});
 const runtime=new Miniflare({compatibilityDate:'2026-07-01',cf:false,...workerdBundle(bundle,`
  export default {async fetch(request){
   const bytes=new Uint8Array(await request.arrayBuffer()),chunks=[];
   const source=(async function*(){for(let offset=0;offset<bytes.length;offset+=7)yield bytes.subarray(offset,offset+7);})();
   try {
    for await(const chunk of api.gunzipMembers(source,new AbortController().signal,false,()=>{throw new Error('unexpected warning');})) chunks.push(new Uint8Array(chunk));
    return new Response(new Blob(chunks));
   } catch(error) {return new Response(error.message,{status:422});}
  }};`)});
 try {
  const response=await runtime.dispatchFetch('https://gzip.test',{method:'POST',body:compressed});
  expect(response.status).toBe(200);
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(payload);
  const corrupt=Buffer.from(compressed);
  corrupt[corrupt.length-8]!^=1;
  const rejected=await runtime.dispatchFetch('https://gzip.test',{method:'POST',body:corrupt});
  expect(rejected.status).toBe(422);
  expect(await rejected.text()).toBe('incorrect data check (CRC)');
  const badHeader=Buffer.from(compressed);badHeader[header.length]!^=1;
  const headerRejected=await runtime.dispatchFetch('https://gzip.test',{method:'POST',body:badHeader});
  expect(headerRejected.status).toBe(422);
  expect(await headerRejected.text()).toBe('header crc mismatch');
 } finally {await runtime.dispose();}
});

it('retires an in-flight compression read in a Node-free Worker', async () => {
 const bundle=await build({stdin:{contents:'export * from "./packages/compression/dist/index.js";',resolveDir:process.cwd()},bundle:true,platform:'browser',conditions:['workerd'],format:'esm',write:false,metafile:true,loader:{'.wasm':'copy'},outdir:'out/compression-worker'});
 for (const output of Object.values(bundle.metafile!.outputs)) expect(output.imports.filter(entry=>entry.external)).toEqual([]);
 const runtime=new Miniflare({compatibilityDate:'2026-07-01',cf:false,...workerdBundle(bundle,`
 export default {async fetch(){
  let release,enter,returned=0;
  const entered=new Promise(resolve=>{enter=resolve;});
  const source={[Symbol.asyncIterator](){return {
   next(){enter();return new Promise(resolve=>{release=resolve;});},
   async return(){returned++;return {done:true};}
  };}};
  const {CodecReader}=api.createCompressionCodec();
  const reader=new CodecReader(source,new AbortController().signal);
  const reading=reader.chunk();await entered;const closing=reader.close();
  release({done:false,value:new Uint8Array([1,2,3])});
  const delivered=await reading;await closing;await reader.close();
  return Response.json({delivered:delivered!==undefined,returned,closedRead:await reader.chunk()===undefined,nodeFree:typeof process==='undefined'&&typeof Buffer==='undefined'});
 }};`)});
 try {
  const response=await runtime.dispatchFetch('http://worker/');expect(response.status).toBe(200);
  expect(await response.json()).toEqual({delivered:false,returned:1,closedRead:true,nodeFree:true});
 } finally {await runtime.dispose();}
});

it('stops suspended byte codecs after close in a Node-free Worker', async () => {
 const plain=Uint8Array.from({length:4096},(_,i)=>i%251);
 const vectors={raw:Array.from(deflateRawSync(plain)),zlib:Array.from(deflateSync(plain)),gzip:Array.from(gzipSync(plain))};
 const bundle=await build({stdin:{contents:'export * from "./packages/compression/dist/index.js";',resolveDir:process.cwd()},bundle:true,platform:'browser',conditions:['workerd'],format:'esm',write:false,metafile:true,loader:{'.wasm':'copy'},outdir:'out/compression-worker'});
 for(const output of Object.values(bundle.metafile!.outputs))expect(output.imports.filter(entry=>entry.external)).toEqual([]);
 const runtime=new Miniflare({compatibilityDate:'2026-07-01',cf:false,...workerdBundle(bundle,`
 export default {async fetch(){
  const vectors=${JSON.stringify(vectors)},results=[];
  for(const format of ['raw','zlib','gzip'])for(const direction of ['encode','decode']){
   const input=direction==='encode'?Uint8Array.from({length:4096},(_,i)=>i%251):new Uint8Array(vectors[format]);
   const codec=api.createByteCodec({format,direction,chunkSize:7}),iterator=codec.push(input,true);
   const first=iterator.next();codec.close();let error;
   try{iterator.next();}catch(failure){error=failure.message;}
   results.push({yielded:!first.done,error,complete:codec.complete});codec.close();
  }
  return Response.json({results,nodeFree:typeof process==='undefined'&&typeof Buffer==='undefined'});
 }};`)});
 try{
  const response=await runtime.dispatchFetch('http://worker/');expect(response.status).toBe(200);
  expect(await response.json()).toEqual({results:Array.from({length:6},()=>({yielded:true,error:'codec is closed',complete:false})),nodeFree:true});
 }finally{await runtime.dispose();}
});
