import { workerdBundle } from "../../../../scripts/workerd-bundle.fixture.js";
import { beforeAll, expect, it } from "vitest";
import { build } from "esbuild";
import { Miniflare } from "miniflare";
import { fileURLToPath } from "node:url";
let worker: ReturnType<typeof workerdBundle>;
beforeAll(async () => {
  const bundle = await build({ stdin: { resolveDir: fileURLToPath(new URL("../../../../", import.meta.url)), sourcefile: "object-stream-worker.ts", contents: `
 import {anonymousFileSystem,rangeFileSystem} from './packages/pdf-ast/testing/fuse.ts';
 import {saveRetainedDocumentChunks} from './packages/pdf-ast/src/edit/retained-save.ts';
 import {cosArray,cosDict,cosName,cosNumber,cosRef} from './packages/pdf-ast/src/ast.ts';
 export default {async fetch(request,env){
 const {count}=await request.json();let handles=0,closed=0,writes=0,reads=0,peak=0;
 const files=new Map();
 const fs=anonymousFileSystem({
 create(){const file={id:String(++handles),size:0};files.set(file.id,file);return file;},size:file=>file.size,
 async write(file,position,bytes){if(bytes.length>16384)throw Error('large write');writes++;await env.BACKING.fetch('https://backing/'+file.id+'?at='+position,{method:'PUT',body:bytes});file.size=Math.max(file.size,position+bytes.length);},
 async read(file,position,length){if(length>16384)throw Error('large read');reads++;return new Uint8Array(await(await env.BACKING.fetch('https://backing/'+file.id+'?at='+position+'&length='+length)).arrayBuffer());},
 async release(file){closed++;files.delete(file.id);await env.BACKING.fetch('https://backing/'+file.id,{method:'DELETE'});}
 });

 const root=cosDict({Type:cosName('Catalog'),Pages:cosRef(2)});
 const page=()=>cosDict({Type:cosName('Page'),Parent:cosRef(2),MediaBox:cosArray([0,0,100,200].map(value=>cosNumber(value))),Resources:cosDict({})});
 const value=n=>n===1?root:n===2?cosDict({Type:cosName('Pages'),Count:cosNumber(count),Kids:cosArray([])}):page();
 const document={crossReference:{rootRef:cosRef(1),version:'1.3',index:{async *entries(){for(let n=1;n<=count+2;n++)yield {objectNumber:n,type:'uncompressed'};}}},objects:{async get(n){return {value:value(n)};}},async lookup(node){return node?{value:node.kind==='ref'?value(node.objectNumber):node}:undefined;},async *pages(){for(let i=0;i<count;i++)yield {index:i,reference:cosRef(i+3),dict:page()};}};
 // A view's extent is its requested length, not its entire Wasm backing memory.
 const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const size=typeof args[0]==='number'?args[0]:args[0] instanceof ArrayBuffer?(args[2]??args[0].byteLength-(args[1]??0)):args[0]?.byteLength??args[0]?.length??0;peak=Math.max(peak,size);if(size>65536)throw Error('unbounded allocation '+size);return Reflect.construct(target,args);}});
 try{let bytes=0;for await(const chunk of saveRetainedDocumentChunks(document,{fs,directory:'/'},{objectStreams:'generate',chunkBytes:4096})){if(chunk.length>4096)throw Error('large output');bytes+=chunk.length;await Promise.resolve();}
 return Response.json({bytes,handles,closed,writes,reads,peak,files:files.size,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});
 }finally{globalThis.Uint8Array=Native;}
 }};` }, bundle: true, write: false, platform: "browser", conditions: ["workerd"], loader: {".wasm": "copy"}, outdir: "out/pdf-worker", format: "esm", metafile: true, logLevel: "silent" });
  expect(Object.values(bundle.metafile!.outputs).flatMap(output => output.imports.filter(entry => !entry.path.endsWith(".wasm")))).toEqual([]);
  worker = workerdBundle(bundle, "export default api.default;");
});
it("generates growing object streams in Workerd with external caller storage", async () => {
 const backing=new Map<string,Uint8Array>();
 const runtime=new Miniflare({compatibilityDate:"2026-07-01",cf:false,...worker,serviceBindings:{BACKING:async(request:Request)=>{
  const url=new URL(request.url),at=Number(url.searchParams.get("at")),key=url.pathname;
  if(request.method==="DELETE"){backing.delete(key);return new Response();}
  if(request.method==="PUT"){const chunk=new Uint8Array(await request.arrayBuffer()),old=backing.get(key)??new Uint8Array(),next=new Uint8Array(Math.max(old.length,at+chunk.length));next.set(old);next.set(chunk,at);backing.set(key,next);return new Response();}
  return new Response(backing.get(key)?.slice(at,at+Number(url.searchParams.get("length"))));
 }}});

 try { for (const count of [256, 1024]) {
   const response = await runtime.dispatchFetch("https://objects/", { method: "POST", body: JSON.stringify({ count }) });
   if (response.status !== 200) throw new Error(await response.text());
   const result = await response.json() as { bytes: number; handles: number; closed: number; writes: number; reads: number; peak: number; files: number; nodeGlobals: boolean };
   expect(result.bytes).toBeGreaterThan(count); expect(result.peak).toBeLessThanOrEqual(65536);
   expect(result.handles).toBeGreaterThan(0); expect(result.closed).toBe(result.handles);
   expect(result.writes).toBeGreaterThan(0); expect(result.reads).toBeGreaterThan(0); expect(result.files).toBe(0); expect(result.nodeGlobals).toBe(false); expect(backing.size).toBe(0);
 } } finally { await runtime.dispose(); }
}, 15000);
