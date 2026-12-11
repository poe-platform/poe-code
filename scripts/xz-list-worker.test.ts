import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {expect,it} from "vitest";
import {workerdBundle} from "./workerd-bundle.fixture.js";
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
