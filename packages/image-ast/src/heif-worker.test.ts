import { spillStorage } from "../tests/spill-storage.js";
import { workerdBundle } from "../../../scripts/workerd-bundle.fixture.js";
import { expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
import { readFileSync } from "node:fs";
it("encodes HEIF in Workerd with bounded I/O and releases injected scratch", async () => {
  const bundle = await build({plugins: [spillStorage],
    stdin: {
      resolveDir: fileURLToPath(new URL("../../../", import.meta.url)),
      sourcefile: "stream-output-worker.ts",
      contents: `
 import sharp, {decodeHeifImage} from './packages/image-ast/src/index.ts';
 import {createMemoryFuseFileSystem} from '@poe-code/safe-fs/core';
 export default {async fetch(request,env){
 const {observeInfo,avif}=await request.json();let handles=0,closed=0,writes=0,maxAllocation=0,maxNativeAllocation=0;
 const native=createMemoryFuseFileSystem(),ids=new Map();
 const fs=new Proxy(native,{get(target,key){
 if(key==='createAnonymous')return async(...args)=>{const file=await target.createAnonymous(...args);ids.set(file.fh,++handles);return file;};
 if(key==='write')return async(ino,fh,position,bytes)=>{if(bytes.length>16384)throw new Error('large write');writes++;await env.SCRATCH.fetch('https://scratch/'+ids.get(fh)+'?position='+position,{method:'PUT',body:bytes});return bytes.length;};
 if(key==='read')return async(ino,fh,position,maximum)=>{if(maximum>16384)throw new Error('large read');const result=await env.SCRATCH.fetch('https://scratch/'+ids.get(fh)+'?position='+position+'&length='+maximum);return new Uint8Array(await result.arrayBuffer());};
 if(key==='release')return async(...args)=>{await target.release(...args);ids.delete(args[1]);closed++;};
 const value=Reflect.get(target,key,target);return typeof value==='function'?value.bind(target):value;
 }});
 const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=args[0],length=typeof value==='number'?value:value?.byteLength??value?.length??0;if(value instanceof ArrayBuffer){maxNativeAllocation=Math.max(maxNativeAllocation,length);if(length>268435456)throw new Error('large native arena');}else{maxAllocation=Math.max(maxAllocation,length);if(length>65536)throw new Error('large allocation');}return Reflect.construct(target,args);}});
 const input=sharp({create:{width:531,height:513,channels:4,background:'red'},filesystem:fs,workingDirectory:'/'}).heif();let error,chunks=0;
 if(observeInfo)input.on('info',()=>{});
 let decoded;try{const raster=decodeHeifImage(Uint8Array.from(atob(avif),c=>c.charCodeAt(0)));decoded={width:raster.width,height:raster.height,icc:raster.icc.length,alpha:[...new Set(raster.data.filter((_,i)=>i%4===3))].sort((a,b)=>a-b)};for await(const bytes of input){chunks++;}}
 catch(reason){error=reason.message;}
 finally{try{await input.dispose();}finally{await fs.destroy();globalThis.Uint8Array=Native;}}
 return Response.json({decoded,error,chunks,handles,closed,writes,maxAllocation,maxNativeAllocation,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});
 }};`
    },
    bundle: true,
    write: false,
    platform: "browser",
    conditions: ["workerd"],
    format: "esm",
    loader: {".wasm": "copy"},
    outdir: "out/workerd-fixture",
    metafile: true,
    logLevel: "silent"
  });
  expect(Object.values(bundle.metafile!.outputs).flatMap((output) => output.imports.filter(entry => entry.external || !entry.path.endsWith(".wasm")))).toEqual([]);
  const scratch = new Map<string, Uint8Array>();
  const runtime = new Miniflare({
    compatibilityDate: "2026-07-01",
    cf: false,
    ...workerdBundle(bundle, "export default api.default;"),
    serviceBindings: {
      SCRATCH: async (request) => {
        const url = new URL(request.url),
          position = Number(url.searchParams.get("position")),
          key = url.pathname + ":" + position;
        if (request.method === "PUT") {
          scratch.set(key, new Uint8Array(await request.arrayBuffer()));
          return new Response();
        }
        return new Response(scratch.get(key)?.slice(0, Number(url.searchParams.get("length"))));
      }
    }
  });
  try {
    for (const observeInfo of [false, true]) {
      const response = await runtime.dispatchFetch("https://output/", {
        method: "POST",
        body: JSON.stringify({ observeInfo, avif: readFileSync(new URL("./fixtures/avif/alpha-profile.avif", import.meta.url)).toString("base64") })
      });
      expect(response.status).toBe(200);
      const result = (await response.json()) as {
        decoded: { width: number; height: number; icc: number; alpha: number[] };
        error: string;
        total: number;
        chunks: number;
        handles: number;
        closed: number;
        writes: number;
        maxAllocation: number;
        maxNativeAllocation: number;
        nodeGlobals: boolean;
      };
      expect(result.error).toBeUndefined();
      expect(result.decoded).toEqual({ width: 64, height: 48, icc: 588, alpha: [0, 85, 170, 255] });
      expect(result.chunks).toBeGreaterThan(0);
      expect(result.handles).toBeGreaterThan(0);
      expect(result.closed).toBe(result.handles);
      expect(result.writes).toBeGreaterThan(0);
      expect(result.maxAllocation).toBeLessThanOrEqual(65536);
      expect(result.maxNativeAllocation).toBeLessThanOrEqual(268435456);
      expect(result.nodeGlobals).toBe(false);
    }
  } finally {
    await runtime.dispose();
  }
}, 15000);
