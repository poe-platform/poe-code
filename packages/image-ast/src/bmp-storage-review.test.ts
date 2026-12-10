import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import {createHash} from "node:crypto";
import { onTestFinished, expect, it, vi } from "vitest";

import type {FuseFileSystem} from "@poe-code/safe-fs/contracts";
import type {RgbaImage} from "./ast.js";
import sharp from "./index.js";
import {decodeBmpImage,encodeBmpImage} from "./codecs/netpbm.js";
import {decodeBmpToStorage,encodeBmpFromStorage} from "./codecs/bmp-storage.js";
function fixture(spec:{bpp:number;topDown:boolean;truncated:number;density:number;width?:number}):Uint8Array {const {bpp,topDown,truncated,density}=spec,width=spec.width??9,height=3,paletteCount=bpp<=8?1<<bpp:0,offset=54+paletteCount*4,stride=Math.floor((width*bpp+31)/32)*4,full=new Uint8Array(offset+stride*height),view=new DataView(full.buffer);full[0]=66;full[1]=77;view.setUint32(2,full.length,true);view.setUint32(10,offset,true);view.setUint32(14,40,true);view.setInt32(18,width,true);view.setInt32(22,topDown?-height:height,true);view.setUint16(26,1,true);view.setUint16(28,bpp,true);view.setInt32(38,density,true);for(let i=54;i<full.length;i++)full[i]=(i*43+Math.floor(i/7))%256;return full.subarray(0,truncated===0?full.length:truncated===1?offset+Math.floor(stride*height/2):Math.max(54,offset-3));}
// Independent buffered vectors recorded at HEAD 67ac679a55; 16-bit vectors corrected for RGB555.
const vectors:{spec:Parameters<typeof fixture>[0];expected:Omit<RgbaImage,"data">;hash:string;encoded:string}[]=[
{"spec":{"bpp":1,"topDown":false,"truncated":0,"density":0},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":72,"hasAlpha":false},"hash":"8dd879bc4d6c6c40ab5833638941d2289bde8cfc61d546e1a3c3c9775c6d0b69","encoded":"8efa47d5daccd040ddbb759a016ed3a51e4341a47187d77edb1be29c7f2cb6b1"},
{"spec":{"bpp":1,"topDown":true,"truncated":0,"density":11811},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":300,"hasAlpha":false},"hash":"42a96527a1c839b443989a5a426aa4560d619b997be700911e3505a1beed5bea","encoded":"7245352e64c2ae543aede2be682ac887124f11db5af0f01ebcefd62b56506335"},
{"spec":{"bpp":4,"topDown":false,"truncated":0,"density":0},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":72,"hasAlpha":false},"hash":"091d79d429ef338050c65bc8507d072b0523ff85d69ba6052f142959d1194504","encoded":"0b9dea7b46e15de92c7956c3b4073f7fb4024ad3edceb854f1502b7ccf6697df"},
{"spec":{"bpp":4,"topDown":true,"truncated":0,"density":11811},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":300,"hasAlpha":false},"hash":"fcdd50f8f3a2eccfa401e3dac6c45e1242155c6de2546462aa1c412fd4df9091","encoded":"c02059a264e4b2f54a36df678a3cc8dae7d9733a49ad447bfb13ddae16ab9477"},
{"spec":{"bpp":8,"topDown":false,"truncated":0,"density":0},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":72,"hasAlpha":false},"hash":"d212268de21770bcf5acfe01b7ddebcab806a128cd7b95247331bfff2e8c38e5","encoded":"3ef7fdc4743edb404549cf3669cb00bf519671ba88d8c29e51a6b02e1ae8b25b"},
{"spec":{"bpp":8,"topDown":true,"truncated":0,"density":11811},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":300,"hasAlpha":false},"hash":"7daf2bc8332a87b31c2057237a981d6eb6407f730015e7e6d2e42fb0e2ecbabc","encoded":"5ff5bcfc47c869ea03e8929e915e8a6e58edf09834f48a8bc6feaf952402d903"},
{"spec":{"bpp":24,"topDown":false,"truncated":0,"density":0},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":72,"hasAlpha":false},"hash":"b8b1accfb90a7ec54ce506b2e1198fb9126d0cdc79dc6c9f39e900d5a27f8422","encoded":"5fc6c2dabaa424c61b10b65c161ea80d8323cb9da096c328a2269db295ca99fe"},
{"spec":{"bpp":24,"topDown":true,"truncated":0,"density":11811},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":300,"hasAlpha":false},"hash":"2120ce3e85bd0b575befa88d76a93c9634efaaccf2cae9259e4afea8f4721738","encoded":"8e6ee853b02ce5791550992189383d128db0f629043d4a0e592229c5c0013611"},
{"spec":{"bpp":32,"topDown":false,"truncated":0,"density":0},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":4,"depth":"uchar","density":72,"hasAlpha":true},"hash":"201805b47d567d79941c55a2f01cb1d008ad82cc04172552309771c98dba1c1d","encoded":"a80d3a706f4cb3d49cebc3622d8fe5614025d9b4f041997219d3b055bbec875b"},
{"spec":{"bpp":32,"topDown":true,"truncated":0,"density":11811},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":4,"depth":"uchar","density":300,"hasAlpha":true},"hash":"b7330f41ca36242956fc950911760c34701bb47134ee91163b522ba0ba84883d","encoded":"af0bb0b293493a80b182235a5836830be8f4931a81168acffa65fa0ccd9dc660"},
{"spec":{"bpp":16,"topDown":false,"truncated":0,"density":0},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":72,"hasAlpha":false},"hash":"d9ae1cc7ad959f43a074af32c8729d47850c8da758af6b4eafc534d73f76248e","encoded":"a0284cf7c4d2f9808f0d218105ad3b16b87cc51ed45d3580cc398acf607e7915"},
{"spec":{"bpp":16,"topDown":true,"truncated":0,"density":11811},"expected":{"width":9,"height":3,"format":"bmp","space":"srgb","channels":3,"depth":"uchar","density":300,"hasAlpha":false},"hash":"677f69c58340f5dda5e02032be57e99e27f1c778feeca5ec0c56865ddc84fce7","encoded":"68480d0c90499efc64b3cd55990b8ff54a06e59c71cfe78e82cf2acd1c8c57e4"},
];
function backing(){const memory=new Uint8Array(1024*1024),borrowed=new Uint8Array(4096);let end=8;return {memory,storage:{allocate:vi.fn((length:number)=>{const position=end;end+=length;if(end>memory.length)throw new Error("fixture exhausted");return position;}),write:vi.fn(async(position:number,bytes:Uint8Array)=>{if(position<8||position+bytes.length>end||bytes.length>4096)throw new Error("invalid storage write");memory.set(bytes,position);}),read:vi.fn(async(position:number,length:number)=>{if(length>4096||position<8||position+length>end)throw new Error("invalid backing read");borrowed.fill(37);borrowed.set(memory.subarray(position,position+length));return borrowed.subarray(0,length);})}};}
function source(bytes:Uint8Array){const borrowed=new Uint8Array(4096);return {size:bytes.length,read:vi.fn(async(position:number,length:number)=>{if(length>4096||position+length>bytes.length)throw new Error("invalid source read");borrowed.fill(39);borrowed.set(bytes.subarray(position,position+length));return borrowed.subarray(0,length);})};}
const digest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
it.each([1,4,8,24])("decodes %i-bit CORE headers with bounded raster allocation",async bpp=>{
 const windows=fixture({bpp,topDown:false,truncated:0,density:0}),expected=decodeBmpImage(windows),paletteCount=bpp<=8?1<<bpp:0,offset=26+paletteCount*3;
 const bytes=new Uint8Array(windows.length-28-paletteCount),view=new DataView(bytes.buffer);
 bytes.set(windows.subarray(0,14));view.setUint32(2,bytes.length,true);view.setUint32(10,offset,true);view.setUint32(14,12,true);view.setUint16(18,9,true);view.setUint16(20,3,true);view.setUint16(22,1,true);view.setUint16(24,bpp,true);
 for(let i=0;i<paletteCount;i++)bytes.set(windows.subarray(54+i*4,57+i*4),26+i*3);
 bytes.set(windows.subarray(54+paletteCount*4),offset);
 const {storage,memory}=backing();
 const actual=await decodeBmpToStorage(source(bytes),storage,new AbortController().signal,{limitInputPixels:27});
 expect(storage.allocate).toHaveBeenCalledExactlyOnceWith(108);
 expect(memory.subarray(actual.position,actual.position+108)).toEqual(expected.data);
 expect(decodeBmpImage(bytes)).toEqual(expected);
});
for (const bpp of [1, 4, 8, 16, 24, 32]) for (const topDown of [false, true]) {
 it.each([1, 2])(`rejects truncated ${bpp}-bit rows (topDown=${topDown}, truncation=%i) before allocation`, async truncated => {
  const bytes=fixture({bpp,topDown,truncated,density:0}),{storage}=backing();
  expect(()=>decodeBmpImage(bytes)).toThrow("Invalid BMP file size");
  await expect(decodeBmpToStorage(source(bytes),storage,new AbortController().signal)).rejects.toThrow("Invalid BMP file size");
  expect(storage.allocate).not.toHaveBeenCalled();
 });
}
for (const bpp of [0, 2, 12, 48]) for (const topDown of [false, true]) {
 it(`rejects unsupported ${bpp}-bit rows (topDown=${topDown}) before allocation`, async () => {
  const bytes=fixture({bpp,topDown,truncated:0,density:0}),{storage}=backing();
  expect(()=>decodeBmpImage(bytes)).toThrow("Unsupported BMP bits per pixel");
  await expect(decodeBmpToStorage(source(bytes),storage,new AbortController().signal)).rejects.toThrow("Unsupported BMP bits per pixel");
  expect(storage.allocate).not.toHaveBeenCalled();
 });
}
it.each(vectors)("preserves BMP bpp=$spec.bpp topDown=$spec.topDown truncated=$spec.truncated",async vector=>{
 const bytes=fixture(vector.spec),copy=new Uint8Array(bytes),{storage,memory}=backing(),signal=new AbortController().signal,actual=await decodeBmpToStorage(source(bytes),storage,signal),buffered=decodeBmpImage(bytes);
 const expected = {...vector.expected,...(vector.spec.density ? {resolution:{x:vector.spec.density,y:0,unit:"meter"}} : {})};
 expect({...actual,position:undefined}).toEqual(expected);expect({...buffered,data:undefined}).toEqual(expected);expect(digest(buffered.data)).toBe(vector.hash);expect(digest(memory.subarray(actual.position,actual.position+actual.width*actual.height*4))).toBe(vector.hash);expect(digest(encodeBmpImage(buffered))).toBe(vector.encoded);
 const hash=createHash("sha256");for await(const chunk of encodeBmpFromStorage(actual,storage,signal))hash.update(chunk);expect(hash.digest("hex")).toBe(vector.encoded);expect(bytes).toEqual(copy);
});
it.each([4097,4098,4099,4100])("bounds wide row buffers and preserves padding at width %i",async width=>{
 const bytes=fixture({bpp:24,topDown:false,truncated:0,density:11811,width}),expected=decodeBmpImage(bytes),encoded=encodeBmpImage(expected),{storage,memory}=backing(),input=source(bytes),Original=Uint8Array;
 vi.stubGlobal("Uint8Array",new Proxy(Original,{construct(target,args){const length=typeof args[0]==="number"?args[0]:args[0]?.length??0;if(length>4096)throw new Error("unbounded BMP allocation");return Reflect.construct(target,args);}}));
 try{const image=await decodeBmpToStorage(input,storage,new AbortController().signal);expect(Buffer.compare(memory.subarray(image.position,image.position+expected.data.length),expected.data)).toBe(0);const hash=createHash("sha256");for await(const chunk of encodeBmpFromStorage(image,storage,new AbortController().signal)){expect(chunk.length).toBeLessThanOrEqual(4096);hash.update(chunk);}expect(hash.digest("hex")).toBe(digest(encoded));}finally{vi.unstubAllGlobals();}
});
it("honours encoder pull demand and owns chunks after later reads",async()=>{const {storage}=backing(),image=await decodeBmpToStorage(source(fixture({bpp:32,topDown:true,truncated:0,density:0,width:3001})),storage,new AbortController().signal),stream=encodeBmpFromStorage(image,storage,new AbortController().signal);await stream.next();expect(storage.read).not.toHaveBeenCalled();const first=await stream.next(),copy=new Uint8Array(first.value!);await stream.next();expect(first.value).toEqual(copy);const reads=storage.read.mock.calls.length;await stream.return(undefined);await stream.next();expect(storage.read).toHaveBeenCalledTimes(reads);});
it.each(["start","read","write"])("preserves BMP decode %s cancellation",async phase=>{const {storage}=backing(),input=source(fixture(vectors[0]!.spec)),controller=new AbortController(),reason={phase};let reads=0,writes=0;if(phase==="start")controller.abort(reason);if(phase==="read"){const read=input.read.getMockImplementation()!;input.read.mockImplementationOnce(async(position,length)=>{const bytes=await read(position,length);reads=1;controller.abort(reason);return bytes;});}if(phase==="write")storage.write.mockImplementationOnce(async()=>{reads=input.read.mock.calls.length;writes=1;controller.abort(reason);});await expect(decodeBmpToStorage(input,storage,controller.signal)).rejects.toBe(reason);expect(input.read).toHaveBeenCalledTimes(reads);expect(storage.write).toHaveBeenCalledTimes(writes);});
it("preserves cancellation between encoder chunks",async()=>{const {storage}=backing(),image=await decodeBmpToStorage(source(fixture(vectors[0]!.spec)),storage,new AbortController().signal),controller=new AbortController(),reason={cancel:"header"},stream=encodeBmpFromStorage(image,storage,controller.signal);await stream.next();controller.abort(reason);await expect(stream.next()).rejects.toBe(reason);expect(storage.read).not.toHaveBeenCalled();});
it.each(["read","write","allocate"])("propagates BMP %s failures",async phase=>{const {storage}=backing(),input=source(fixture(vectors[0]!.spec)),reason=new Error(phase);if(phase==="read")input.read.mockResolvedValueOnce(new Uint8Array(3));if(phase==="write")storage.write.mockRejectedValueOnce(reason);if(phase==="allocate")storage.allocate.mockReturnValueOnce(-1);const result=decodeBmpToStorage(input,storage,new AbortController().signal);if(phase==="write")await expect(result).rejects.toBe(reason);else await expect(result).rejects.toThrow(phase==="read"?"Truncated BMP source":"Invalid image backing allocation");});
it("rejects explicit pixel limits before allocation",async()=>{const {storage}=backing();await expect(decodeBmpToStorage(source(fixture(vectors[0]!.spec)),storage,new AbortController().signal,{limitInputPixels:26})).rejects.toThrow("pixel limit");expect(storage.allocate).not.toHaveBeenCalled();});
it.each(["signature","short","width","height"])("rejects BMP %s admission before allocation",async kind=>{const {storage}=backing(),bytes=fixture(vectors[0]!.spec);if(kind==="signature")bytes[0]=0;if(kind==="width"||kind==="height")new DataView(bytes.buffer).setInt32(kind==="width"?18:22,0,true);await expect(decodeBmpToStorage(source(kind==="short"?bytes.subarray(0,25):bytes),storage,new AbortController().signal)).rejects.toThrow();expect(storage.allocate).not.toHaveBeenCalled();});
function guarded(fs:FuseFileSystem,overrides:Partial<FuseFileSystem>={}):FuseFileSystem{return new Proxy(fs,{get(target,key){if(Object.hasOwn(overrides,key))return Reflect.get(overrides,key);if(key==="readFile"||key==="writeFile")return()=>{throw new Error("whole-file I/O forbidden");};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});}
it.each([1,4,8,24,32])("infers BMP output and metadata for %i-bit files without extension",async bpp=>{const fs=createMemoryFuseFileSystem();
onTestFinished(() => fs.destroy());
const bytes=fixture({bpp,topDown:true,truncated:0,density:11811});
await writeFuseFile(fs, "/in", bytes);const expected=sharp(bytes).flip().toBufferWithObjectSync(),actual=await sharp("/in",{filesystem:guarded(fs)}).flip().toFile("/out");expect(actual).toEqual(expected.info);expect(await readFuseFile(fs, "/out")).toEqual(expected.data);});
it.each(["version","read","abort"])("preserves destination after BMP %s failure and closes handle",async phase=>{const fs=createMemoryFuseFileSystem();
onTestFinished(() => fs.destroy());
const bytes=fixture(vectors[0]!.spec),controller=new AbortController(),reason={cancel:"BMP"};
await writeFuseFile(fs, "/in", bytes);await writeFuseFile(fs, "/out", Uint8Array.of(42));let closed=0;
 let stats=0;
 const filesystem=guarded(fs,{
  async getattr(ino,fh,options){const stat=await fs.getattr(ino,fh,options);return fh && ++stats>2 && phase==="version"?{...stat,revision:{} as NonNullable<typeof stat.revision>}:stat;},
  async read(ino,fh,position,length,options){if(phase==="abort")controller.abort(reason);return phase==="read"?new Uint8Array():fs.read(ino,fh,position,Math.min(length,7),options);},
  async release(ino,fh){closed++;await fs.release(ino,fh);throw new Error("secondary close failure");}
 });
 const result=sharp("/in",{filesystem,signal:controller.signal}).png().toFile("/out");if(phase==="abort")await expect(result).rejects.toBe(reason);else await expect(result).rejects.toMatchObject({code:phase==="read"?"EIO":"EAGAIN"});expect(closed).toBe(1);expect(await readFuseFile(fs, "/out")).toEqual(Uint8Array.of(42));expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["in","out"]);
});

it.each([
 {name:"reserved zero bytes",base64:"Qk1OAAAAAAAAADYAAAAoAAAAAwAAAAIAAAABACAAAAAAABgAAAAAAAAAAAAAAAAAAAAAAAAA////AAAAAACAgIAAAAD/AAD/AAD/AAAA",alpha:[255,255,255,255,255,255]},
 {name:"meaningful alpha",base64:"Qk1OAAAAAAAAADYAAAAoAAAAAwAAAAIAAAABACAAAAAAABgAAAAAAAAAAAAAAAAAAAAAAAAA/////wAAAICAgIBAAAD/AAD/AID/AAD/",alpha:[0,128,255,255,128,64]}
])("decodes BI_RGB $name in buffered and stored paths",async({base64,alpha})=>{
 const bytes=Buffer.from(base64,"base64"),rgb=[[255,0,0],[0,255,0],[0,0,255],[255,255,255],[0,0,0],[128,128,128]];
 const expected=Uint8Array.from(rgb.flatMap((pixel,index)=>[...pixel,alpha[index]!]));
 const {storage,memory}=backing(),actual=await decodeBmpToStorage(source(bytes),storage,new AbortController().signal);
 expect(memory.subarray(actual.position,actual.position+24)).toEqual(expected);
 expect(decodeBmpImage(bytes).data).toEqual(expected);
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());await writeFuseFile(fs, "/input.bmp", bytes);
 await sharp("/input.bmp",{filesystem:fs}).png().toFile("/output.png");
 expect(sharp(await readFuseFile(fs, "/output.png")).raw().toBufferSync()).toEqual(expected);
});

it.each([false,true])("preserves a final nonzero alpha sample with topDown=%s",async topDown=>{
 const bytes=fixture({bpp:32,topDown,truncated:0,density:0,width:1100});
 for(let offset=57;offset<bytes.length;offset+=4)bytes[offset]=0;
 bytes[bytes.length-1]=64;
 const expected=new Uint8Array(1100*3*4);
 for(let y=0;y<3;y++)for(let x=0;x<1100;x++){
  const src=54+((topDown?y:2-y)*1100+x)*4,dst=(y*1100+x)*4;
  expected.set([bytes[src+2]!,bytes[src+1]!,bytes[src]!,bytes[src+3]!],dst);
 }
 const {storage,memory}=backing(),actual=await decodeBmpToStorage(source(bytes),storage,new AbortController().signal);
 expect(memory.subarray(actual.position,actual.position+expected.length)).toEqual(expected);
 expect(decodeBmpImage(bytes).data).toEqual(expected);
});
