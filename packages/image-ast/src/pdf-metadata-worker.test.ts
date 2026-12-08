import { workerdBundle } from "../../../scripts/workerd-bundle.fixture.js";
import {expect,it} from "vitest";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {fileURLToPath} from "node:url";
import {PdfDocument,cosDict,cosString,dictGet,dictSet} from "@poe-code/pdf-ast";
import sharp from "./index.js";

it.each([0,8192,32768])("inspects PDF metadata with %i replacement repetitions in Workerd using staging-only backing",async repetitions=>{
 const pixels=new Uint8Array(257*257*4);let state=1234567;for(let i=0;i<pixels.length;i++){state^=state<<13;state^=state>>>17;state^=state<<5;pixels[i]=state&255;}
 const encoded=await sharp(pixels,{raw:{width:257,height:257,channels:4}}).toFormat("pdf").toBuffer();
 const document=PdfDocument.load(encoded),page=document.getPage(0).pageDict,resources=dictGet(page,"Resources");
 expect(resources?.kind).toBe("dict");
 if(repetitions&&resources?.kind==="dict")dictSet(resources,"Properties",cosDict({Replacement:cosDict({ActualText:cosString("replacement".repeat(repetitions))})}));
 const bytes=document.save();expect(bytes.length).toBeGreaterThan(131072);
 const expected=await sharp(bytes).metadata();
 const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../../../",import.meta.url)),sourcefile:"pdf-metadata-worker.ts",contents:`
 import sharp from './packages/image-ast/src/index.ts';
 export default {async fetch(request,env){const {size}=await request.json();let id=0,opened=0,closed=0,removed=0,maxAllocation=0,reads=0;const root={},input={id:'input',size:BigInt(size),revision:{}},files=new Map([['input',input]]);
 const stat=(ino)=>({type:ino===root?'directory':'file',size:ino.size??0n,allocatedBytes:ino.size??0n,nlink:1,mode:448,uid:0,gid:0,atimeNs:0n,mtimeNs:0n,ctimeNs:0n,revision:ino.revision??root});
 const fs={root,async getattr(ino){return stat(ino);},async access(){},async forget(){},async readlink(){throw Error('unexpected symlink');},
 async lookup(parent,name){if(parent!==root||new TextDecoder().decode(name)!=='input')throw Error('unexpected lookup');return {ino:input,attr:stat(input)};},
 async open(ino){opened++;return {ino};},
 async createAnonymous(){const ino={id:String(++id),size:0n,revision:{}};files.set(ino.id,ino);opened++;return {ino,fh:{ino},attr:stat(ino)};},
 async read(ino,fh,position,length){if(length>65536)throw Error('large request');reads++;const response=await env.BACKING.fetch('https://backing/'+ino.id+'?position='+position+'&length='+length);return new Uint8Array(await response.arrayBuffer());},
 async write(ino,fh,position,chunk){if(chunk.length>65536)throw Error('large write');await env.BACKING.fetch('https://backing/'+ino.id+'?position='+position,{method:'PUT',body:chunk});const end=position+BigInt(chunk.length);if(end>ino.size)ino.size=end;ino.revision={};return chunk.length;},
 async release(ino){closed++;if(ino!==input){files.delete(ino.id);removed++;await env.BACKING.fetch('https://backing/'+ino.id,{method:'DELETE'});}}};
 const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=args[0],length=typeof value==='number'?value:value?.byteLength??value?.length??0;maxAllocation=Math.max(maxAllocation,length);if(length>65536)throw new Error('unbounded PDF allocation '+length);return Reflect.construct(target,args);}});
 try{const metadata=await sharp('/input',{filesystem:fs}).metadata();return Response.json({metadata,opened,closed,removed,files:files.size,reads,maxAllocation,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});}finally{globalThis.Uint8Array=Native;}
 }};`},alias:{"@poe-code/pdf-ast/image":fileURLToPath(new URL("../../pdf-ast/src/image.ts",import.meta.url)),"@poe-code/pdf-ast":fileURLToPath(new URL("../../pdf-ast/src/index.ts",import.meta.url))},bundle:true,write:false,platform:"browser",conditions:["workerd"],format:"esm",loader:{".wasm":"copy"},outdir:"out/workerd-fixture",metafile:true,logLevel:"silent"});
 expect(Object.values(bundle.metafile!.outputs).flatMap(output=>output.imports.filter(entry=>entry.external||!entry.path.endsWith(".wasm")))).toEqual([]);
 const backing=new Map<string,Uint8Array>([["/input",bytes]]);
 const runtime=new Miniflare({compatibilityDate:"2026-07-01",cf:false,...workerdBundle(bundle, "export default api.default;"),serviceBindings:{BACKING:async(request:Request)=>{
  const url=new URL(request.url),key=url.pathname,position=Number(url.searchParams.get("position"));
  if(request.method==="DELETE"){backing.delete(key);return new Response();}
  if(request.method==="PUT"){const chunk=new Uint8Array(await request.arrayBuffer()),old=backing.get(key)??new Uint8Array(),next=new Uint8Array(Math.max(old.length,position+chunk.length));next.set(old);next.set(chunk,position);backing.set(key,next);return new Response();}
  return new Response(backing.get(key)!.slice(position,position+Number(url.searchParams.get("length"))));
 }}});
 try{const response=await runtime.dispatchFetch("https://image/",{method:"POST",body:JSON.stringify({size:bytes.length})});if(response.status!==200)throw new Error(await response.text());const result=await response.json() as {metadata:unknown;opened:number;closed:number;removed:number;files:number;reads:number;maxAllocation:number;nodeGlobals:boolean};
 expect(result.metadata).toEqual(expected);expect(result.opened).toBeGreaterThan(2);expect(result.closed).toBe(result.opened);expect(result.removed).toBe(result.opened-1);expect(result.files).toBe(1);expect(result.reads).toBeGreaterThan(8);expect(result.maxAllocation).toBeLessThanOrEqual(65536);expect(result.nodeGlobals).toBe(false);expect([...backing.keys()]).toEqual(["/input"]);
 }finally{await runtime.dispose();}
});
