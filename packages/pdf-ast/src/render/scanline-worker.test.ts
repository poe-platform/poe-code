import { workerdBundle } from "../../../../scripts/workerd-bundle.fixture.js";
import {expect,it} from "vitest";
import {build} from "esbuild";
import {Miniflare} from "miniflare";
import {fileURLToPath} from "node:url";

it("keeps fill, clip and generated stroke scratch bounded in a Worker",async()=>{
 const bundle=await build({stdin:{resolveDir:fileURLToPath(new URL("../../../../",import.meta.url)),sourcefile:"scanline-worker.ts",contents:`
 import {renderOperationStreamWindow} from './packages/pdf-ast/src/render/raster.ts';
 export default {async fetch(request){
 const thin=new URL(request.url).searchParams.has("thin");
 const stroke=thin||new URL(request.url).searchParams.has("stroke");
 const segments=Array.from({length:4096},()=>({kind:'rect',x:0,y:0,width:16,height:16}));
 const path=stroke?{segments:thin?segments:[{kind:'move',x:0,y:8},{kind:'line',x:16,y:8}],strokeWidth:thin?.06:1000000,lineCap:1,strokeColor:{r:0,g:0,b:1}}:{segments,fillColor:{r:1,g:0,b:0},strokeWidth:0,clipPaths:[{segments,fillRule:'nonzero'}]};
 const Native=Float64Array,push=Array.prototype.push,set=Map.prototype.set;let maximum=0;
 globalThis.Float64Array=new Proxy(Native,{construct(target,args){if(typeof args[0]==='number'){maximum=Math.max(maximum,args[0]*8);if(args[0]*8>65536)throw Error('edge-sized scratch');}return Reflect.construct(target,args);}});
 Map.prototype.set=function(key,value){if(!this.has(key)&&this.size>=1024)throw Error('unbounded coordinate cache');return Reflect.apply(set,this,[key,value]);};
 Array.prototype.push=function(...items){if(this.length+items.length>1024)throw Error('collected geometry');return Reflect.apply(push,this,items);};
 try{const image=await renderOperationStreamWindow({width:16,height:16},async function*(){yield {kind:'path',value:path};},thin?{x:0,y:1,width:1,height:8}:{x:2,y:3,width:7,height:9},{scale:1,transparent:true,thinLineMode:new URL(request.url).searchParams.has("shape")?"shape":"none"});
 if(image.data.some((value,index)=>value!==(index%4===(stroke?2:0)||index%4===3?255:0)))throw Error('incorrect pixels');
 return Response.json({maximum,nodeGlobals:typeof process!=='undefined'||typeof Buffer!=='undefined'});
 }finally{globalThis.Float64Array=Native;Array.prototype.push=push;Map.prototype.set=set;}
 }};`},bundle:true,write:false,platform:"browser",conditions:["workerd"], loader: {".wasm": "copy"}, outdir: "out/pdf-worker",format:"esm",metafile:true,logLevel:"silent"});
 expect(Object.values(bundle.metafile!.outputs).flatMap(output=>output.imports.filter(entry => !entry.path.endsWith(".wasm")))).toEqual([]);
 const runtime=new Miniflare({compatibilityDate:"2026-07-01",cf:false,...workerdBundle(bundle, "export default api.default;")});
 try{for(const query of ["", "?stroke", "?thin", "?thin&shape"]){const response=await runtime.dispatchFetch("https://verify/"+query);if(response.status!==200)throw Error(await response.text());const result=await response.json() as {maximum:number;nodeGlobals:boolean};expect(result.maximum).toBeLessThanOrEqual(65536);expect(result.nodeGlobals).toBe(false);}}finally{await runtime.dispose();}
},15000);
