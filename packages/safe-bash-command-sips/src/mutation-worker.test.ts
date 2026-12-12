import { deepStrictEqual } from "node:assert";
import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import {workerdBundle} from "../../../scripts/workerd-bundle.fixture.js";
import {expect,it} from "vitest";
import sharp,{decodeImage,readImageMetadata} from "@poe-code/image-ast";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {fileURLToPath} from "node:url";
import {runSipsCli} from "./index.js";

for(const publication of ["direct","symlink"] as const)it(`mutates large images using external Worker input, scratch and ${publication} output`,async()=>{
 const width=8192,height=Math.ceil(defaultStorageCacheBytes/(width*3))+1;
 const bytes=await sharp({create:{width,height,channels:3,background:"blue"}}).bmp().toBuffer();
 const args=["-f","horizontal","-p",String(height+1),String(width+1),"-s","format","png","-s","description","caller backed","/in","-o","/out"],files=new Map([["/in",bytes]]),expected=await runSipsCli(args,files),expectedBytes=files.get("/out")!;
 const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../../../",import.meta.url)),sourcefile:"sips-mutation-worker.ts",contents:`
 import {createSipsCommand} from './packages/safe-bash-command-sips/src/index.ts';
 import {createCommandArguments} from 'safe-bash-contracts/command';
 import {FsError} from '@poe-code/safe-fs/contracts';
 export default {async fetch(request,env){const {args,size,publication}=await request.json();let guarded=0,admitted=0,reads=0,sourceClosed=0,scratchOpened=0,scratchClosed=0,outputBytes=0,maxAllocation=0,stdout='',stderr='';const root={},input={},link={},revision={},linkRevision={};
 const stat=ino=>ino===root?{type:'directory',size:0n,anonymousFiles:true,atomicPublication:true}:ino===input?{type:'file',size:BigInt(size),mode:420,revision}:ino===link?{type:'symlink',size:8n,revision:linkRevision}:{type:'file',size:ino.size??0n,revision};
 const fs={root,async lookup(parent,name){const spelling=new TextDecoder().decode(name);if(parent===root&&spelling==='in')return {ino:input,attr:stat(input)};if(parent===root&&spelling==='out'&&publication==='symlink')return {ino:link,attr:stat(link)};throw new FsError('ENOENT');},async forget(){},async access(){},async getattr(ino){return stat(ino);},async readlink(ino){if(ino!==link)throw Error('unexpected readlink');return new TextEncoder().encode('resolved');},async open(ino){if(ino!==input)throw Error('unexpected open');return {};},
 async createAnonymous(){const ino={id:++scratchOpened,size:0n};return {ino,fh:{},attr:stat(ino),creation:'created'};},
 async read(ino,fh,position,length){if(length>16384)throw Error('large read');if(ino===input){if(admitted!==size)throw Error('input admission');reads++;const response=await env.SOURCE.fetch('https://source/?position='+position+'&length='+length);return new Uint8Array(await response.arrayBuffer());}const response=await env.SCRATCH.fetch('https://scratch/?id='+ino.id+'&position='+position+'&length='+length);return new Uint8Array(await response.arrayBuffer());},
 async write(ino,fh,position,bytes){if(bytes.length>16384)throw Error('large scratch write');await env.SCRATCH.fetch('https://scratch/?id='+ino.id+'&position='+position,{method:'PUT',body:bytes});ino.size=position+BigInt(bytes.length)>ino.size?position+BigInt(bytes.length):ino.size;return bytes.length;},
 async release(ino){if(ino===input)sourceClosed++;else{scratchClosed++;await env.SCRATCH.fetch('https://scratch/?id='+ino.id,{method:'DELETE'});}},
 async publish(parent,name,chunks,options){if(parent!==root||new TextDecoder().decode(name)!==(publication==='symlink'?'resolved':'out')||options.expected!==null)throw Error('publication receipt');if(publication==='symlink'){if(!options.ancestors?.some(entry=>entry.parent===root&&new TextDecoder().decode(entry.name)==='out'&&entry.ino===link))throw Error('missing symlink guard');guarded++;}let complete=false;try{for await(const chunk of chunks){if(chunk.length>16384)throw Error('large output');await env.OUTPUT.fetch('https://output/',{method:'PUT',body:chunk});outputBytes+=chunk.length;}await env.OUTPUT.fetch('https://output/',{method:'POST'});complete=true;const ino={size:BigInt(outputBytes)};return {ino,attr:stat(ino)};}finally{if(!complete)await env.OUTPUT.fetch('https://output/',{method:'DELETE'});}}};
 const Native=Uint8Array;globalThis.Uint8Array=new Proxy(Native,{construct(target,args){const value=args[0],length=typeof value==='number'?value:value instanceof ArrayBuffer?(args[2]??value.byteLength-(args[1]??0)):value?.byteLength??value?.length??0;maxAllocation=Math.max(maxAllocation,length);if(length>65536)throw new Error('unbounded image allocation '+length);return Reflect.construct(target,args);}});
 try{const arguments_=createCommandArguments(args),result=await createSipsCommand().execute({command:'sips',args:arguments_.args,argumentValues:arguments_,cwd:'/',env:{},fs,signal:new AbortController().signal,stdin:(async function*(){})(),inputBudget:{maxBytes:size,check(bytes){admitted=bytes;if(bytes>size)throw new Error('input budget');}},stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
 return Response.json({...result,stdout,stderr,guarded,reads,sourceClosed,scratchOpened,scratchClosed,outputBytes,maxAllocation,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});
 }finally{globalThis.Uint8Array=Native;}}};`},bundle:true,write:false,platform:"browser",conditions:["workerd"],format:"esm",loader:{".wasm":"copy"},outdir:"out/workerd-fixture",metafile:true,logLevel:"silent"});
 expect(Object.values(bundle.metafile!.outputs).flatMap(output=>output.imports.filter(entry=>entry.external||!entry.path.endsWith(".wasm")))).toEqual([]);
 const scratch=new Map<string,Uint8Array>(),output:Uint8Array[]=[];let published=false;
 const runtime=new Miniflare({compatibilityDate:"2026-07-01",cf:false,...workerdBundle(bundle, "export default api.default;"),serviceBindings:{
 SOURCE:async(request:Request)=>{const url=new URL(request.url),position=Number(url.searchParams.get("position")),length=Number(url.searchParams.get("length"));return new Response(bytes.slice(position,position+length));},
 SCRATCH:async(request:Request)=>{const url=new URL(request.url),id=url.searchParams.get("id")!,key=id+":"+url.searchParams.get("position");if(request.method==="DELETE"){for(const key of scratch.keys())if(key.startsWith(id+":"))scratch.delete(key);return new Response();}if(request.method==="PUT"){scratch.set(key,new Uint8Array(await request.arrayBuffer()));return new Response();}return new Response(scratch.get(key)?.slice(0,Number(url.searchParams.get("length"))));},
 OUTPUT:async(request:Request)=>{if(request.method==="POST")published=true;else if(request.method==="DELETE")output.length=0;else output.push(new Uint8Array(await request.arrayBuffer()));return new Response();}
 }});
 try{const response=await runtime.dispatchFetch("https://sips/",{method:"POST",body:JSON.stringify({args,size:bytes.length,publication})});if(response.status!==200)throw new Error(await response.text());const result=await response.json() as {guarded:number;exitCode:number;stdout:string;stderr:string;reads:number;sourceClosed:number;scratchOpened:number;scratchClosed:number;outputBytes:number;maxAllocation:number;nodeGlobals:boolean};
 expect({exitCode:result.exitCode,stdout:result.stdout,stderr:result.stderr}).toEqual(expected);expect(published).toBe(true);if(publication==="symlink")expect(result.guarded).toBeGreaterThanOrEqual(1);else expect(result.guarded).toBe(0);expect(result.reads).toBeGreaterThan(64);expect(result.sourceClosed).toBe(1);expect(result.scratchOpened).toBe(2);expect(result.scratchClosed).toBe(2);expect(scratch.size).toBe(0);expect(result.maxAllocation).toBeLessThanOrEqual(65536);expect(result.nodeGlobals).toBe(false);
 const actual=new Uint8Array(result.outputBytes);let position=0;for(const chunk of output){actual.set(chunk,position);position+=chunk.length;}expect(position).toBe(actual.length);deepStrictEqual(decodeImage(actual),decodeImage(expectedBytes));const {size:ignoredActual,...actualMetadata}=readImageMetadata(actual),{size:ignoredExpected,...expectedMetadata}=readImageMetadata(expectedBytes);expect(actualMetadata).toEqual(expectedMetadata);
 }finally{await runtime.dispose();}
},15000);
