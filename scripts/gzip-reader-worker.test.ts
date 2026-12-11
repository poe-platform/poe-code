import {crc32,gzipSync} from "node:zlib";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect,it} from "vitest";
import {workerdBundle} from "./workerd-bundle.fixture.js";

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
