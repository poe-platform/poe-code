import { mkdirFusePath, readFuseDirectory, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import {expect,test} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import {PdfDocument} from "../document.js";
import {PdfRetainedDocument} from "../retained-document.js";
import {PdfFileSource} from "../source.js";
import {encodePng,renderDisplayListToBitmap,renderOperationStreamWindow} from "./raster.js";
import {prepareRetainedImageSampler} from "./retained-image-sampling.js";
import {downscaleImage,sampleImageLinear} from "./image-sampling.js";

test.each([[129,1,8,1],[1,129,1,8],[37,29,8,1],[37,29,1,8]])("streams reduction rows for %i x %i pixels at %i x %i scale",async(width,height,widthScale,heightScale)=>{
 const data=Uint8Array.from({length:width*height*4},(_,i)=>i*31%256),original=data.slice();
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs,"/scratch");
 const storage=new PagedStorage({fs,cwd:"/scratch",env:{},signal:new AbortController().signal},1);
 const position=storage.allocate(data.length);await storage.write(position,data);
 try {
  const sampler=await prepareRetainedImageSampler({name:"test",width,height,bitsPerComponent:8,colorSpace:"DeviceRGB",matrix:[1,0,0,1,0,0],storedRgba:{storage,position}},widthScale,heightScale);
  const reduced=downscaleImage({width,height,data},widthScale,heightScale),expected=new Float64Array(4),actual=new Float64Array(4);
  for(const [u,v] of [[0,0],[1,1],[.3,.7],[.5,.5]]) {
   sampleImageLinear(reduced,u!*reduced.width-.5,(1-v!)*reduced.height-.5,expected);
   await sampler.sample(u!,v!,true,actual);expect(actual).toEqual(expected);
  }
  expect(await storage.read(position,data.length)).toEqual(original);
 }finally{await storage.close();}
});

test("retained raster stages image pixels and reduction levels in caller storage",async()=>{
 const data=Uint8Array.from({length:257*129*4},(_,i)=>i%4===3?(i*17)%256:(i*31)%256);
 const original=PdfDocument.create(),page=original.addPage([29,37]);
 const image=original.embedPng(encodePng({width:257,height:129,data}));
 page.drawImage(image,{x:1,y:2,width:25,height:31});
 const list=page.evaluateDisplayList(),expected=renderDisplayListToBitmap(list,{scale:1});
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");await writeFuseFile(fs, "/input",original.save());
 const source=await PdfFileSource.open(fs,"/input"),storage={fs:fs,directory:"/scratch"};
 const document=await PdfRetainedDocument.open(source,storage),retained=(await document.pages().next()).value!;
 const signal=new AbortController().signal,pixels=new PagedStorage({fs:fs,cwd:"/scratch",env:{},signal});let staged=0;
 const backing={allocate(length:number){staged+=length;return pixels.allocate(length);},read:pixels.read.bind(pixels),write:pixels.write.bind(pixels)};
 try {
  const operations=async function*(){for await(const event of retained.evaluateSteps(storage,{imageStorage:backing,onAllocation(bytes){if(bytes===data.length)throw Error("whole image allocation");}}))if(!event.captured)yield event.operation;};
  const actual=await renderOperationStreamWindow(list,operations,{x:0,y:0,width:29,height:37},{scale:1});
  expect(actual).toEqual(expected);expect(staged).toBeGreaterThan(data.length);
 }finally{await pixels.close();await document.close();await source.close();}
 expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

test("stored images preserve nested groups, luminosity masks and image clips",async()=>{
 const data=Uint8Array.from({length:24},(_,i)=>i*11),fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");
 const signal=new AbortController().signal,storage=new PagedStorage({fs:fs,cwd:"/scratch",env:{},signal});
 const position=storage.allocate(data.length);await storage.write(position,data);
 const image={name:"test",width:3,height:2,bitsPerComponent:8,colorSpace:"DeviceRGB",matrix:[13,2,1,15,1,1] as const,decodedRgba:data};
 const base={pageIndex:0,width:19,height:21,rotation:0 as const,glyphs:[],paths:[],images:[],annotations:[]};
 function operations(stored:boolean):import("../ast.js").PdfPaintOperation[]{
  const value=stored?{...image,decodedRgba:undefined,storedRgba:{storage,position}}:image;
  const operation={kind:"image" as const,value};
  return [{kind:"group",value:{alpha:.7,isolated:false,operations:[operation],blendMode:"Multiply"}},
   {kind:"image",value:{...value,clipImages:[value],softMask:{subtype:"Luminosity",backdrop:{r:.2,g:.3,b:.1},operations:[operation]}}}];
 }
 try{
  for(const scale of [.5,1,2]){
   const expected=renderDisplayListToBitmap({...base,operations:operations(false)},{scale});
   const source=async function*(){yield* operations(true);};
   expect(await renderOperationStreamWindow(base,source,{x:0,y:0,width:expected.width,height:expected.height},{scale})).toEqual(expected);
  }
 }finally{await storage.close();}
 expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});

test.each(["read","write"] as const)("preserves retained pixel %s failures despite source cleanup failure",async method=>{
 const failure=new Error(method),cleanup=new Error("cleanup");let next=1024;
 const storage={allocate(length:number){const position=next;next+=length;return position;},
  async read(_position:number,length:number){if(method==="read")throw failure;return new Uint8Array(length).fill(255);},
  async write(){throw failure;}};
 const value={name:"test",width:16,height:16,bitsPerComponent:8,colorSpace:"DeviceRGB",matrix:[1,0,0,1,0,0] as const,storedRgba:{storage,position:0}};
 const operations=async function*(){try{yield {kind:"image" as const,value};}finally{await Promise.reject(cleanup);}};
 await expect(renderOperationStreamWindow({width:1,height:1},operations,{x:0,y:0,width:1,height:1},{scale:1,transparent:true})).rejects.toBe(failure);
});


test("Splash reduction reads bounded borrowed ranges without allocating reduction levels",async()=>{
 const data=Uint8Array.from({length:257*129*4},(_,i)=>i*31%256),borrowed=new Uint8Array(4096);
 const storage={allocate(){throw Error("unexpected reduction allocation");},async write(){throw Error("unexpected reduction write");},
  async read(position:number,length:number){expect(length).toBeLessThanOrEqual(4096);borrowed.set(data.subarray(position,position+length));return borrowed.subarray(0,length);}};
 const image={name:"test",width:257,height:129,bitsPerComponent:8,colorSpace:"DeviceRGB",matrix:[25,0,0,31,1,2] as const,decodedRgba:data};
 const list={pageIndex:0,width:29,height:37,rotation:0 as const,glyphs:[],paths:[],images:[image],annotations:[]};
 const expected=renderDisplayListToBitmap(list,{scale:1,splashImageSampling:true});
 const operations=async function*(){yield {kind:"image" as const,value:{...image,decodedRgba:undefined,storedRgba:{storage,position:0}}};};
 expect(await renderOperationStreamWindow(list,operations,{x:0,y:0,width:29,height:37},{scale:1,splashImageSampling:true})).toEqual(expected);
});

test("keeps bilevel Splash reads packed in the fixed range cache",async()=>{
 const width=257,height=129,packed=Uint8Array.from({length:Math.ceil(width*height/8)},(_,i)=>i*37%256);
 const palette=[0x125781ff,0xfedcba80] as const,borrowed=new Uint8Array(4096);let reads=0;
 const storage={allocate(){throw Error("unexpected reduction allocation");},async write(){throw Error("unexpected reduction write");},async read(position:number,length:number){reads++;expect(length).toBeLessThanOrEqual(4096);borrowed.set(packed.subarray(position,position+length));return borrowed.subarray(0,length);}};
 const data=Uint8Array.from({length:width*height*4},(_,i)=>{
  const pixel=Math.floor(i/4),color=palette[(packed[Math.floor(pixel/8)]!>>>(7-pixel%8))&1]!;
  return color>>>(24-i%4*8)&255;
 });
 const image={name:"test",width,height,bitsPerComponent:1,colorSpace:"DeviceGray",matrix:[25,0,0,31,1,2] as const,decodedRgba:data};
 const list={pageIndex:0,width:29,height:37,rotation:0 as const,glyphs:[],paths:[],images:[image],annotations:[]};
 const operations=async function*(){yield {kind:"image" as const,value:{...image,decodedRgba:undefined,storedRgba:{storage,position:0,palette}}};};
 expect(await renderOperationStreamWindow(list,operations,{x:0,y:0,width:29,height:37},{scale:1,splashImageSampling:true})).toEqual(renderDisplayListToBitmap(list,{scale:1,splashImageSampling:true}));
 expect(reads).toBe(Math.ceil(packed.length/4096));
});

test("distinguishes palettes when images share packed pixel backing",async()=>{
 const storage={allocate(){throw Error("unexpected allocation");},async write(){throw Error("unexpected write");},async read(){return Uint8Array.of(0);}};
 const base={name:"test",width:1,height:1,bitsPerComponent:1,colorSpace:"DeviceGray",matrix:[1,0,0,1,0,0] as const};
 const operations=async function*(){
  for(const palette of [[0xff0000ff,0xff0000ff],[0x00ff00ff,0x00ff00ff]] as const)
   yield {kind:"image" as const,value:{...base,storedRgba:{storage,position:0,palette}}};
 };
 const result=await renderOperationStreamWindow({width:1,height:1},operations,{x:0,y:0,width:1,height:1},{scale:1});
 expect(result.data).toEqual(Uint8Array.of(0,255,0,255));
});
