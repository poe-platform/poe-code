import { workerdBundle } from "../../../../scripts/workerd-bundle.fixture.js";
import {beforeAll,expect,it} from "vitest";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {fileURLToPath} from "node:url";

let worker: ReturnType<typeof workerdBundle>;
beforeAll(async()=>{
 const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../../../../",import.meta.url)),sourcefile:"sampled-worker.ts",contents:`
 import {anonymousFileSystem,rangeFileSystem} from './packages/pdf-ast/testing/fuse.ts';
 import {convertRetainedContentColor,resolveRetainedMaskParameters,renderRetainedShading} from './packages/pdf-ast/src/extract/retained-color.ts';
 import {PdfRetainedDecodedImage} from './packages/pdf-ast/src/extract/retained-decoded-image.ts';
 import {cosHexString,cosDict,cosNumber,cosName,cosArray,cosRef,cosStream} from './packages/pdf-ast/src/ast.ts';
 export default {async fetch(request,env){
 const {count,mode:requested}=await request.json();const postscript=requested.startsWith("ps:"),mode=postscript?requested.slice(3):requested;let handles=0,closed=0,writes=0,reads=0,peak=0,produced=0;
 const files=new Map();
 const fs=anonymousFileSystem({
 create(){const file={id:String(++handles),size:0};files.set(file.id,file);return file;},size:file=>file.size,
 async write(file,position,bytes){if(bytes.length>16384)throw Error('large write');writes++;await env.BACKING.fetch('https://backing/'+file.id+'?at='+position,{method:'PUT',body:bytes});file.size=Math.max(file.size,position+bytes.length);},
 async read(file,position,length){if(length>16384)throw Error('large read');reads++;return new Uint8Array(await(await env.BACKING.fetch('https://backing/'+file.id+'?at='+position+'&length='+length)).arrayBuffer());},
 async release(file){closed++;files.delete(file.id);await env.BACKING.fetch('https://backing/'+file.id,{method:'DELETE'});}
 });
 const numbers=v=>cosArray(v.map(n=>cosNumber(n))),reference=cosRef(1),kind=Number(mode)||2,mesh=kind>=4;
 const table=cosDict({FunctionType:cosNumber(postscript?4:0),Size:numbers([count]),BitsPerSample:cosNumber(8),Domain:numbers([0,1]),Range:numbers([0,1,0,1,0,1])});
 const shading=cosDict({ShadingType:cosNumber(kind),Function:reference,ColorSpace:cosName('DeviceRGB'),Coords:numbers(kind===3?[0,0,0,0,0,5]:[0,0,4,0]),Domain:numbers(kind===1?[0,4,0,4]:[0,1]),BitsPerCoordinate:cosNumber(8),BitsPerComponent:cosNumber(8),BitsPerFlag:cosNumber(8),VerticesPerRow:cosNumber(2),Decode:numbers([0,4,0,4,0,1])});
 const points=[0,0,0,85,0,170,0,255,85,255,170,255,255,255,255,170,255,85,255,0,170,0,85,0,85,85,85,170,170,170,170,85];
 const payload=kind===4?new Uint8Array([0,0,0,128,0,255,0,128,0,0,255,128]):kind===5?new Uint8Array([0,0,128,255,0,128,0,255,128,255,255,128]):new Uint8Array([0,...points.slice(0,kind===6?24:32),128,128,128,128]);
 const document={depthLimit:100,async lookup(node){if(!node)return undefined;if(node?.kind==='ref')return {value:node.objectNumber===1?table:shading,stream:true,reference:node};return {value:node};},objects:{async *decodeStream(number){if(number===2){yield payload;return;}if(postscript){
 const encode=new TextEncoder(),start=encode.encode('{ pop '),end=encode.encode('0.5 dup dup }');produced+=start.length;yield start;
 const body='1 pop '.repeat(128)+'%'+'.'.repeat(4096-128*6-2)+'\\n',chunk=encode.encode(body);
 for(let at=0;at<count*3;at+=chunk.length){produced+=chunk.length;yield chunk;}produced+=end.length;yield end;return;}
 const chunk=new Uint8Array(4096).fill(128);for(let at=0;at<count*3;at+=chunk.length){const bytes=chunk.subarray(0,Math.min(chunk.length,count*3-at));produced+=bytes.length;yield bytes;}}}};
 const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const length=typeof args[0]==='number'?args[0]:args[0]?.byteLength??args[0]?.length??0;peak=Math.max(peak,length);if(length>65536)throw Error('unbounded sample allocation '+length);return Reflect.construct(target,args);}});
 try{
  const storage={fs,directory:'/'};let values;
  if(mode==='tint')values=await convertRetainedContentColor(document,cosArray([cosName('Separation'),cosName('Spot'),cosName('DeviceRGB'),reference]),'Spot',[0.5],undefined,storage);
  else if(mode==='mask'){const result=await resolveRetainedMaskParameters(document,cosDict({TR:reference}),cosStream(cosDict(),new Uint8Array()),undefined,storage);values=[result.transferMap[0],result.transferMap[128],result.transferMap[255]];}
  else if(mode==='image'||mode==='palette'){
   const tint=cosArray([cosName('Separation'),cosName('Spot'),cosName('DeviceRGB'),reference]);
   const color=mode==='palette'?cosArray([cosName('Indexed'),tint,cosNumber(1),cosHexString(new Uint8Array([0,255]))]):tint;
   const owner=await PdfRetainedDecodedImage.open(document,{dict:cosDict({Width:cosNumber(2),Height:cosNumber(1),BitsPerComponent:cosNumber(8),ColorSpace:color}),async *contents(){yield new Uint8Array([0,mode==='palette'?1:255]);}},storage);
   try{values=[];for await(const row of owner.rows())values.push(...row);}finally{await owner.close();}
  }
  else {const result=await renderRetainedShading(document,mesh?cosRef(2):shading,{matrix:[1,0,0,1,0,0],bounds:[0,0,4,4],alpha:1,name:'test'},storage);values=Array.from(result.decodedRgba);}
  return Response.json({values,files:files.size,handles,closed,writes,reads,peak,produced,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});
 }finally{globalThis.Uint8Array=Native;}
 }};`},bundle:true,write:false,platform:"browser",conditions:["workerd"], loader: {".wasm": "copy"}, outdir: "out/pdf-worker",format:"esm",metafile:true,logLevel:"silent"});
 expect(Object.values(bundle.metafile!.outputs).flatMap(o=>o.imports.filter(entry => !entry.path.endsWith(".wasm")))).toEqual([]);
 worker = workerdBundle(bundle, "export default api.default;");
});
it.each(["tint","mask","image","palette","ps:tint","ps:image","1","2","3","4","5","6","7"])("uses bounded external backing for growing %s functions in Workerd",async mode=>{
 const backing=new Map<string,Uint8Array>();
 const runtime=new Miniflare({compatibilityDate:"2026-07-01",cf:false,...worker,serviceBindings:{BACKING:async(request:Request)=>{
  const url=new URL(request.url),at=Number(url.searchParams.get("at")),key=url.pathname;
  if(request.method==="DELETE"){backing.delete(key);return new Response();}
  if(request.method==="PUT"){const chunk=new Uint8Array(await request.arrayBuffer()),old=backing.get(key)??new Uint8Array(),next=new Uint8Array(Math.max(old.length,at+chunk.length));next.set(old);next.set(chunk,at);backing.set(key,next);return new Response();}
  return new Response(backing.get(key)?.slice(at,at+Number(url.searchParams.get("length"))));
 }}});
 try{for(const count of [65536,131072]){
  const response=await runtime.dispatchFetch("https://sample/",{method:"POST",body:JSON.stringify({count,mode})});if(response.status!==200)throw Error(mode+": "+await response.text());
  const result=await response.json() as {values:number[];files:number;handles:number;closed:number;writes:number;reads:number;peak:number;produced:number;nodeGlobals:boolean};
  if(mode==="ps:tint")expect(result.values).toEqual([0.5,0.5,0.5]);
  else if(mode==="tint")expect(result.values).toEqual([128/255,128/255,128/255]);
  else if(mode==="mask")expect(result.values).toEqual([128,128,128]);
  else {expect(result.values.some((value,i)=>i%4===3&&value>0)).toBe(true);for(let i=0;i<result.values.length;i+=4)if(result.values[i+3])expect(result.values.slice(i,i+3)).toEqual([128,128,128]);}
  expect(result.files).toBe(0);expect(result.produced).toBe(count*3+(mode.startsWith("ps:")?19:0));expect(result.handles).toBeGreaterThan(0);expect(result.closed).toBe(result.handles);expect(result.writes).toBeGreaterThan(8);expect(result.reads).toBeGreaterThan(0);expect(result.peak).toBeLessThanOrEqual(65536);expect(result.nodeGlobals).toBe(false);expect(backing.size).toBe(0);
 }}finally{await runtime.dispose();}
},15000);
