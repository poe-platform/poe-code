import { spillStorage } from "../tests/spill-storage.js";
import {workerdBundle} from "../../../scripts/workerd-bundle.fixture.js";
import {readPngMetadataFromSource} from "./codecs/png-storage.js";
import {readJpegMetadataFromSource} from "./codecs/jpeg-input-storage.js";
import {readJpegMetadata} from "./codecs/jpeg.js";
import { onTestFinished, afterAll, beforeAll, describe, expect, it } from "vitest";
import sharp from "./index.js";
import {readPngMetadata} from "./codecs/png.js";
import {buildExifApp1Segment} from "./codecs/exif.js";
import {makeChunk,PNG_SIGNATURE} from "./codecs/png-chunks.js";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";

function join(chunks:Uint8Array[]):Uint8Array {
 const bytes=new Uint8Array(chunks.reduce((n,c)=>n+c.length,0));let at=0;
 for(const chunk of chunks){bytes.set(chunk,at);at+=chunk.length;}return bytes;
}
function png(depth:number,color:number,trns:boolean,interlace:number):Uint8Array {
 const header=new Uint8Array(13),view=new DataView(header.buffer);
 view.setUint32(0,17);view.setUint32(4,19);header[8]=depth;header[9]=color;header[12]=interlace;
 const phys=new Uint8Array(9);new DataView(phys.buffer).setUint32(0,5669);phys[8]=1;
 return join([PNG_SIGNATURE,makeChunk("IHDR",header),makeChunk("pHYs",phys),
 ...(color===3?[makeChunk("PLTE",Uint8Array.of(0,0,0))]:[]),
 ...(trns?[makeChunk("tRNS",new Uint8Array())]:[]),makeChunk("eXIf",buildExifApp1Segment({orientation:6,density:144})),
 makeChunk("IDAT",Uint8Array.of(1,2,3)),makeChunk("IEND",new Uint8Array())]);
}
for(const depth of [1,2,4,8,16]) for(const color of [0,2,3,4,6]) for(const trns of [false,true]) {
 it(`preserves PNG metadata ${depth}/${color}/${trns}`,async()=>{
  const bytes=png(depth,color,trns,depth%2),expected=readPngMetadata(bytes);
  expect(expected).toMatchSnapshot({exif: expect.any(Uint8Array)});
  expect(await readPngMetadataFromSource(source(bytes),new AbortController().signal)).toEqual(expected);
 });
}
for(const length of [0,8,23,24,28,29,32,33,45,76,128]) it(`preserves truncated PNG metadata at ${length}`,async()=>{
 const input=png(8,6,false,0).subarray(0,length);
 let result:unknown;try {result=readPngMetadata(input);}catch(error){result=(error as Error).message;}
 expect(result).toMatchSnapshot(typeof result === "object" && result !== null && "exif" in result ? {exif: expect.any(Uint8Array)} : undefined);
 let actual:unknown;try{actual=await readPngMetadataFromSource(source(input),new AbortController().signal);}catch(error){actual=(error as Error).message;}
 expect(actual).toEqual(result);
});
for(const format of ["png","jpeg","webp","bmp","ppm","pgm","pbm"] as const) it(`reads file ${format} metadata without whole-file I/O or pixel storage`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const bytes=await sharp({create:{width:91,height:73,channels:3,background:"red"}}).toFormat(format).toBuffer();
 await writeFuseFile(fs, "/image",bytes);
 const expected=await sharp(bytes).metadata();
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="createAnonymous")return ()=>{throw new Error("metadata must not buffer the file or allocate pixel storage");};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 expect(await sharp("/image",{filesystem:guarded}).metadata()).toEqual(expected);
});

function source(bytes:Uint8Array) {
 const borrowed=new Uint8Array(4096);
 return {size:bytes.length,async read(position:number,length:number){
  expect(length).toBeLessThanOrEqual(4096);borrowed.fill(0);borrowed.set(bytes.subarray(position,position+length));
  return borrowed.subarray(0,length);
 }};
}
for(const marker of [0xc0,0xc1,0xc2])for(const channels of [1,3,4])it(`preserves JPEG frame metadata ${marker}/${channels}`,async()=>{
 const segment=(marker:number,data:Uint8Array)=>join([Uint8Array.of(255,marker,(data.length+2)>>>8,(data.length+2)&255),data]);
 const bytes=join([Uint8Array.of(255,216),segment(0xe1,buildExifApp1Segment({orientation:8,density:300})),segment(marker,Uint8Array.of(8,1,2,3,4,channels)),Uint8Array.of(255,217)]);
 expect(await readJpegMetadataFromSource(source(bytes),new AbortController().signal)).toEqual(readJpegMetadata(bytes));
});
it("seeks across large PNG ancillary blocks and offset EXIF values with bounded reads",async()=>{
 const header=png(16,0,true,1).subarray(0,33),exif=new Uint8Array(256*1024),view=new DataView(exif.buffer);
 exif.set([73,73,42,0]);view.setUint32(4,200000,true);view.setUint16(200000,2,true);
 view.setUint16(200002,0x0112,true);view.setUint16(200004,3,true);view.setUint16(200010,7,true);
 view.setUint16(200014,0x011a,true);view.setUint16(200016,5,true);view.setUint32(200022,220000,true);
 view.setUint32(220000,240,true);view.setUint32(220004,1,true);
 const bytes=join([header,makeChunk("unknown",new Uint8Array(128*1024)),makeChunk("eXIf",exif),makeChunk("IDAT",new Uint8Array(256*1024)),makeChunk("IEND",new Uint8Array())]);
 expect(await readPngMetadataFromSource(source(bytes),new AbortController().signal)).toEqual(readPngMetadata(bytes));
});
for(const mode of ["read","cancel","changed","close"] as const)it(`closes metadata source on ${mode}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const controller=new AbortController(),reason=new Error(mode);
 await writeFuseFile(fs, "/image",png(8,6,false,0));let closed=0,reads=0,callbackCount=0;
 let stats=0;
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="read")return async(...args:Parameters<typeof target.read>)=>{reads++;if(reads===2 && mode==="read")throw reason;if(reads===2 && mode==="cancel")controller.abort(reason);return target.read(args[0],args[1],args[2],Math.min(7,args[3]),args[4]);};
  if(key==="getattr")return async(...args:Parameters<typeof target.getattr>)=>{const attr=await target.getattr(...args);return args[1] && ++stats>2 && mode==="changed"?{...attr,size:attr.size+1n}:attr;};
  if(key==="release")return async(...args:Parameters<typeof target.release>)=>{closed++;await target.release(...args);if(mode==="close")throw reason;};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 const promise=sharp("/image",{filesystem:guarded,signal:controller.signal}).metadata(error=>{callbackCount++;expect(error).not.toBeNull();});
 if(mode==="changed")await expect(promise).rejects.toMatchObject({code:"EAGAIN"});else await expect(promise).rejects.toBe(reason);
 expect(closed).toBe(1);expect(callbackCount).toBe(1);
});
it("reads raw metadata from stat without reading samples",async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());await writeFuseFile(fs, "/raw",new Uint8Array(4096));
 const raw={width:17,height:19,channels:2 as const,depth:"ushort" as const};
 const expected=await sharp(new Uint8Array(4096),{raw}).metadata();
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="read" || key==="createAnonymous")return ()=>{throw new Error("raw metadata must not read samples or allocate backing");};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 expect(await sharp("/raw",{raw,filesystem:guarded}).metadata()).toEqual(expected);
});
it("does not turn metadata inspection into an implicit file snapshot",async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 await writeFuseFile(fs, "/image",await sharp({create:{width:7,height:9,channels:3,background:"red"}}).png().toBuffer());
 const image=sharp("/image",{filesystem:fs});expect((await image.metadata()).width).toBe(7);
 await writeFuseFile(fs, "/image",await sharp({create:{width:11,height:13,channels:3,background:"blue"}}).png().toBuffer());
 expect((await image.metadata()).width).toBe(11);expect((await image.png().toFile("/output.png")).width).toBe(11);
});

import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {fileURLToPath} from "node:url";
async function metadataWorkerFixture(){
 const segment=(marker:number,data:Uint8Array)=>join([Uint8Array.of(255,marker,(data.length+2)>>>8,(data.length+2)&255),data]);
 const app=new Uint8Array(65533);app.set(buildExifApp1Segment({orientation:8,density:144}));
 const smallWebp=await sharp({create:{width:17,height:19,channels:4,background:"red"}}).webp().toBuffer();
 const largeWebp=new Uint8Array(smallWebp.length+8+256*1024);largeWebp.set(smallWebp.subarray(0,12));largeWebp.set([74,85,78,75],12);
 new DataView(largeWebp.buffer).setUint32(16,256*1024,true);largeWebp.set(smallWebp.subarray(12),20+256*1024);new DataView(largeWebp.buffer).setUint32(4,largeWebp.length-8,true);
 // One delay beyond the 1 MiB cache forces external backing eviction.
 const gifFrames=262145,gif=new Uint8Array(14+gifFrames*23);gif.set([71,73,70,56,57,97,1,0,1,0,0,0,0]);
 for(let i=0;i<gifFrames;i++)gif.set([33,249,4,0,i&255,(i>>>8)&255,0,0,44,0,0,0,0,1,0,1,0,0,2,2,68,1,0],13+i*23);gif[gif.length-1]=59;
 const cases=[
  {bytes:join([png(8,0,true,1).subarray(0,33),makeChunk("tEXt",new Uint8Array(256*1024)),makeChunk("IEND",new Uint8Array())]),options:{}},
  {bytes:join([Uint8Array.of(255,216),segment(0xe1,app),segment(0xe1,app),segment(0xe1,app),segment(0xc2,Uint8Array.of(8,1,3,3,5,3)),Uint8Array.of(255,217)]),options:{}},
  {bytes:new Uint8Array(256*1024),options:{raw:{width:257,height:129,channels:2 as const,depth:"ushort" as const}}},
  {bytes:new TextEncoder().encode("P6\n#"+"x".repeat(256*1024)+"\n17 19\n65535\n"),options:{}},
  {bytes:await sharp({create:{width:1024,height:64,channels:3,background:"red"}}).bmp().toBuffer(),options:{}},
  {bytes:largeWebp,options:{}},
  {bytes:await sharp({create:{width:531,height:513,channels:4,background:"red"}}).tiff().toBuffer(),options:{}},
  {bytes:await sharp({create:{width:531,height:513,channels:4,background:"red"}}).png().toBuffer(),options:{},transform:true},
  {bytes:gif,options:{},inspect:true},
  {bytes:await sharp({create:{width:531,height:513,channels:4,background:"red"}}).png().toBuffer(),options:{},joined:true},
  {bytes:await sharp({create:{width:1024,height:1024,channels:3,background:"blue"}}).bmp().toBuffer(),options:{},stream:true}
 ];
 const expected=await Promise.all(cases.map(async sample=>{
  const metadata=await (sample.joined?sharp([sample.bytes,sample.bytes],{join:{across:2,shim:7}}):sample.transform?sharp(sample.bytes,sample.options).resize(401,257).withMetadata({density:144,orientation:6}):sharp(sample.bytes,sample.options)).metadata();
  if(!sample.inspect)return metadata;const {delay,...fields}=metadata;return {...fields,count:delay!.length,first:delay![0],last:delay!.at(-1)};
 }));
 const bundle=await build({plugins: [spillStorage],stdin:{resolveDir:fileURLToPath(new URL("../../../",import.meta.url)),sourcefile:"metadata-worker.ts",contents:`
 import sharp from './packages/image-ast/src/index.ts';
 export default {async fetch(request,env){
  const {id,size,options,transform,inspect,joined,stream}=await request.json();let reads=0,closed=0,scratchClosed=0,scratchWrites=0,largestAllocation=0;
  const root={},sourceInode={size:BigInt(size)},scratch=new Set();
  const stat=(ino)=>({type:ino===root?'directory':'file',size:ino.size??0n,allocatedBytes:ino.size??0n,nlink:1,mode:448,uid:0,gid:0,atimeNs:0n,mtimeNs:0n,ctimeNs:0n,revision:ino});
  const filesystem={root,async getattr(ino){return stat(ino);},async access(){},async forget(){},async readlink(){throw Error('unexpected symlink');},
   async lookup(parent,name){if(parent!==root||new TextDecoder().decode(name)!=='image')throw Error('unexpected lookup');return {ino:sourceInode,attr:stat(sourceInode)};},
   async open(ino){return {ino};},async createAnonymous(){const ino={size:0n};scratch.add(ino);return {ino,fh:{ino},attr:stat(ino)};},
   async write(ino,fh,position,bytes){if(bytes.length>16384)throw Error('large scratch write');scratchWrites++;const response=await env.SCRATCH.fetch('https://scratch/'+id+'?position='+position,{method:'PUT',body:bytes});if(!response.ok)throw Error('scratch write failed');const end=position+BigInt(bytes.length);if(end>ino.size)ino.size=end;return bytes.length;},
   async read(ino,fh,position,length){if(ino===sourceInode){if(length>4096)throw Error('large transfer');reads++;const response=await env.SOURCE.fetch('https://source/'+id+'?position='+position+'&length='+length);if(!response.ok)throw Error('source failed');return new Uint8Array(await response.arrayBuffer());}
    if(length>16384)throw Error('large scratch read');const response=await env.SCRATCH.fetch('https://scratch/'+id+'?position='+position+'&length='+length);if(!response.ok)throw Error('scratch read failed');return new Uint8Array(await response.arrayBuffer());},
   async release(ino){if(ino===sourceInode)closed++;else{scratch.delete(ino);scratchClosed++;}}
  };
  const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=args[0],length=typeof value==='number'?value:value instanceof ArrayBuffer?(args[2]??value.byteLength-(args[1]??0)):value?.byteLength??value?.length??0;largestAllocation=Math.max(largestAllocation,length);if(length>65536)throw new Error('unbounded metadata allocation');return Reflect.construct(target,args);}});
  let metadata,input;try{input=stream?sharp({ ...options,filesystem,workingDirectory:'/' }):joined?sharp(['/image','/image'],{...options,filesystem,join:{across:2,shim:7}}):sharp('/image',{...options,filesystem});if(stream){const writer=input.writable.getWriter();for(let position=0;position<size;position+=4096){const response=await env.SOURCE.fetch('https://source/'+id+'?position='+position+'&length='+Math.min(4096,size-position));reads++;await writer.write(new Uint8Array(await response.arrayBuffer()));}await writer.close();}metadata=inspect?await input.inspectMetadata(async meta=>{const {storedDelay,delay,...fields}=meta;if(delay!==undefined)throw new Error("materialized delays");return {...fields,count:storedDelay.length,first:await storedDelay.at(0),last:await storedDelay.at(storedDelay.length-1)};}):await (transform?input.resize(401,257).withMetadata({density:144,orientation:6}):input).metadata();}finally{await input?.dispose();globalThis.Uint8Array=Native;}
  return Response.json({metadata,reads,closed,scratchClosed,scratchWrites,largestAllocation,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});
 }};`},bundle:true,write:false,platform:"browser",conditions:["workerd"],format:"esm",loader:{".wasm":"copy"},outdir:"out/workerd-fixture",metafile:true,logLevel:"silent"});
 expect(Object.values(bundle.metafile!.outputs).flatMap(output=>output.imports.filter(entry=>entry.external||!entry.path.endsWith(".wasm")))).toEqual([]);
 expect(Object.keys(bundle.metafile!.inputs).some(input=>input.startsWith("node:"))).toBe(false);
 const scratch=new Map<string,Uint8Array>();
 const runtime=new Miniflare({compatibilityDate:"2026-07-01",cf:false,...workerdBundle(bundle, "export default api.default;"),serviceBindings:{SCRATCH:async request=>{
  const url=new URL(request.url),position=Number(url.searchParams.get("position")),key=url.pathname+":"+position;
  if(request.method==="PUT"){const bytes=new Uint8Array(await request.arrayBuffer());if(bytes.length>16384)return new Response(null,{status:400});scratch.set(key,bytes);return new Response();}
  const length=Number(url.searchParams.get("length"));return new Response(scratch.get(key)?.slice(0,length)??new Uint8Array(length));
 },SOURCE:async request=>{
  const url=new URL(request.url),id=Number(url.pathname.slice(1)),position=Number(url.searchParams.get("position")),length=Number(url.searchParams.get("length"));
  if(!Number.isSafeInteger(position)||position<0||!Number.isSafeInteger(length)||length<0||length>4096)return new Response(null,{status:400});
  return new Response(cases[id]!.bytes.slice(position,position+length));
 }}});
 return {runtime,cases,expected};
}
describe("externally retained metadata in Workerd",()=>{
 let fixture:Awaited<ReturnType<typeof metadataWorkerFixture>>;
 beforeAll(async()=>{fixture=await metadataWorkerFixture();},15000);
 afterAll(async()=>{await fixture?.runtime.dispose();});
 it.each(["PNG","JPEG","raw","Netpbm","BMP","WebP","TIFF","transformed","GIF delays","joined","stream"].map((name,id)=>({name,id})))("inspects $name without whole-file allocation",async ({id})=>{
  const {runtime,cases,expected}=fixture;
  const sample=cases[id]!;
   const response=await runtime.dispatchFetch("https://metadata/",{method:"POST",body:JSON.stringify({id,size:sample.bytes.length,options:sample.options,transform:sample.transform,inspect:sample.inspect,joined:sample.joined,stream:sample.stream})});
   expect(response.status).toBe(200);
   const result=await response.json() as {metadata:unknown;reads:number;closed:number;scratchClosed:number;scratchWrites:number;largestAllocation:number;nodeGlobals:boolean};
   // GIF delay inspection spills beyond its cache; close discards resident dirty pages.
   if(id>=7){expect(result.scratchClosed).toBe(1);expect(result.scratchWrites).toBeGreaterThanOrEqual(id===8?1:65);}else expect(result.scratchClosed).toBe(0);
   expect(result.metadata).toEqual(JSON.parse(JSON.stringify(expected[id])));expect(result.closed).toBe(sample.stream?0:1);expect(result.nodeGlobals).toBe(false);
   expect(result.largestAllocation).toBeLessThanOrEqual(id===5?4096:65536);if(id===2)expect(result.reads).toBe(0);else expect(result.reads).toBeGreaterThan(0);
 },15000);
});

import {readImageMetadataFromSource} from "./codecs/metadata-source.js";
import {readImageMetadata} from "./codecs/index.js";
for(const magic of ["P1","P2","P3","P4","P5","P6"])for(const end of ["\n","\r\n"," # final comment\r\n"])it(`preserves Netpbm metadata ${magic}/${JSON.stringify(end)}`,async()=>{
 const header=new TextEncoder().encode(`${magic}\n# header comment\n17\t19\n${magic==="P1"||magic==="P4"?"":"65535"}${end}`);
 const samples=17*19*(magic==="P3"||magic==="P6"?3:1);
 const payload=magic==="P1"||magic==="P2"||magic==="P3"?new TextEncoder().encode("1 ".repeat(samples)):new Uint8Array(magic==="P4"?3*19:samples*2);
 const bytes=join([header,payload]);
 expect(await readImageMetadataFromSource(source(bytes),new AbortController().signal)).toEqual(readImageMetadata(bytes));
});
for(const format of ["png","jpeg","bmp","ppm","tiff"] as const)it(`preserves ${format} pixel admission during file metadata`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const bytes=await sharp({create:{width:31,height:19,channels:3,background:"red"}}).toFormat(format).toBuffer();await writeFuseFile(fs, "/image",bytes);
 await expect(sharp("/image",{filesystem:fs,limitInputPixels:1}).metadata()).rejects.toThrow("Input image exceeds pixel limit");
});

for(const compression of ["none","deflate","lzw","packbits"] as const) it(`reads TIFF ${compression} metadata without caller backing`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const bytes=await sharp({create:{width:531,height:513,channels:4,background:"red"}}).tiff({compression}).toBuffer();
 await writeFuseFile(fs, "/image",bytes);let opened=0,closed=0;
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="read")return async(...args:Parameters<typeof target.read>)=>{expect(args[3]).toBeLessThanOrEqual(16384);return target.read(...args);};
  if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{opened++;return target.createAnonymous!(...args);};
  if(key==="release")return async(...args:Parameters<typeof target.release>)=>{await target.release(...args);if(args[0]!==target.root)closed++;};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 expect(await sharp("/image",{filesystem:guarded}).metadata()).toEqual(await sharp(bytes).metadata());
 expect(opened).toBe(0);expect(closed).toBe(1);
});

for(const mode of ["success","read","cancel","close"] as const) it(`closes TIFF metadata source on ${mode}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const controller=new AbortController(),failure=new Error(`injected ${mode}`);
 const bytes=await sharp({create:{width:31,height:19,channels:4,background:"red"}}).tiff().toBuffer();
 await writeFuseFile(fs, "/input.tiff",bytes);
 const expected=await sharp(bytes).metadata();
 let sourceHandles=0,reads=0;
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="createAnonymous") return ()=>{throw new Error("metadata must not buffer pixels or allocate scratch");};
  if(key==="open") return async(...args:Parameters<typeof target.open>)=>{const handle=await target.open(...args);sourceHandles++;return handle;};
  if(key==="read") return async(...args:Parameters<typeof target.read>)=>{
   reads++;if(reads===2 && mode==="read")throw failure;if(reads===2 && mode==="cancel")controller.abort(failure);
   // Short reads keep the injected failure inside the bounded window fill.
   return target.read(args[0],args[1],args[2],Math.min(7,args[3]),args[4]);
  };
  if(key==="release") return async(...args:Parameters<typeof target.release>)=>{sourceHandles--;await target.release(...args);if(mode==="close")throw failure;};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 let callbackCount=0;
 const result=sharp("/input.tiff",{filesystem:guarded,signal:controller.signal}).metadata((error,value)=>{
  callbackCount++;if(mode==="success"){expect(error).toBeNull();expect(value).toEqual(expected);}else expect(error).toBe(failure);
 });
 if(mode==="success") expect(await result).toEqual(expected);else await expect(result).rejects.toBe(failure);
 expect(callbackCount).toBe(1);expect(sourceHandles).toBe(0);
 expect((await readFuseDirectory(fs, "/")).map(({name,type})=>({name:new TextDecoder().decode(name),type}))).toEqual([{name:"input.tiff",type:"file"}]);
 expect(await readFuseFile(fs, "/input.tiff")).toEqual(bytes);
});
