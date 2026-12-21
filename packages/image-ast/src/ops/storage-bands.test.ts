import {expect,it} from "vitest";
import {createMemoryFuseFileSystem,readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage,PagedStorageCache} from "@poe-code/safe-fs/storage";
import type {RgbaImage} from "../ast.js";
import type {StoredRgbaImage} from "../codecs/png-storage.js";
import {applyExifOrientation} from "./transform.js";
import {transformStoredImage} from "./storage.js";

it("finishes destination bands without repeatedly spilling the same pages",async()=>{
  const width=1024,height=257,bytes=width*height*4;
  const fs=createMemoryFuseFileSystem({maxBytes:8*1024*1024}),signal=new AbortController().signal;
  const cache=new PagedStorageCache(64),storage=new PagedStorage({fs,cwd:"/",env:{},signal},64,cache);
  const write=fs.write!.bind(fs);let written=0;
  fs.write=async(...args)=>{written+=args[3].length;return write(...args);};
  try {
    const position=storage.allocate(bytes),data=Uint8Array.from({length:bytes},(_,i)=>(i*17+Math.floor(i/13))%256);
    await storage.write(position,data);written=0;
    const image:StoredRgbaImage={width,height,position,format:"png",space:"srgb",channels:4,depth:"uchar",hasAlpha:true};
    const result=await transformStoredImage(image,storage,{kind:"rotate",angle:90,background:{r:0,g:0,b:0,a:255}},signal);
    expect(cache.residentBytes).toBeLessThanOrEqual(1024*1024);
    expect(written).toBeLessThan(bytes*3);
    const expected=applyExifOrientation({...image,data,orientation:6});
    for(let offset=0;offset<bytes;offset+=4096) {
      const length=Math.min(4096,bytes-offset);
      expect(Buffer.compare(await storage.read(result.position+offset,length),expected.data.subarray(offset,offset+length))).toBe(0);
    }
  } finally {
    await storage.close();expect(cache.residentBytes).toBe(0);
    expect(await readFuseDirectory(fs,"/")).toEqual([]);await fs.destroy();
  }
});

it("bounds scratch traffic when index, high-depth and working-color planes coexist",async()=>{
  const width=257,height=257,count=width*height,strides=[4,1,8,32,32];
  const fs=createMemoryFuseFileSystem({maxBytes:16*1024*1024}),signal=new AbortController().signal;
  const cache=new PagedStorageCache(64),storage=new PagedStorage({fs,cwd:"/",env:{},signal},64,cache);
  const read=fs.read.bind(fs),write=fs.write!.bind(fs);let readBytes=0,written=0;
  fs.read=async(...args)=>{const bytes=await read(...args);readBytes+=bytes.length;return bytes;};
  fs.write=async(...args)=>{written+=args[3].length;return write(...args);};
  try {
    const positions=[];
    for(const stride of strides) {
      const position=storage.allocate(count*stride);positions.push(position);
      await storage.write(position,new Uint8Array(count*stride));
    }
    readBytes=0;written=0;
    const image:StoredRgbaImage={width,height,position:positions[0]!,format:"png",space:"srgb",channels:4,depth:"ushort",hasAlpha:true,orientation:6,
      storedPngIndices:{position:positions[1]!,width,height},storedData16:{position:positions[2]!,length:count*4},storedEvaluateSamples:positions[3]!,storedHueSamples:positions[4]!};
    await transformStoredImage(image,storage,{kind:"autoOrient"},signal);
    const sourceBytes=count*77;
    expect(written).toBeLessThan(sourceBytes*3);
    expect(readBytes+written).toBeLessThan(sourceBytes*12);
    expect(cache.residentBytes).toBeLessThanOrEqual(1024*1024);
  } finally {
    await storage.close();expect(cache.residentBytes).toBe(0);
    expect(await readFuseDirectory(fs,"/")).toEqual([]);await fs.destroy();
  }
});

it("releases scratch after a transposed rotation exhausts a finite backing quota",async()=>{
  const fs=createMemoryFuseFileSystem({maxBytes:4*16384}),signal=new AbortController().signal;
  const cache=new PagedStorageCache(1),storage=new PagedStorage({fs,cwd:"/",env:{},signal},1,cache);
  try {
    const width=128,height=128,position=storage.allocate(width*height*4);
    await storage.write(position,new Uint8Array(width*height*4));
    const image:StoredRgbaImage={width,height,position,format:"png",space:"srgb",channels:4,depth:"uchar",hasAlpha:true};
    await expect(transformStoredImage({...image,orientation:6},storage,{kind:"autoOrient"},signal)).rejects.toMatchObject({code:"ENOSPC"});
    expect(cache.residentBytes).toBeLessThanOrEqual(16384);
  } finally {
    await storage.close();expect(cache.residentBytes).toBe(0);
    expect(await readFuseDirectory(fs,"/")).toEqual([]);await fs.destroy();
  }
});

it.each([1,2,3,4,5,6,7,8])("preserves every stored plane and metadata for orientation %i",async orientation=>{
  for(const [width,height] of [[1,1],[1,65],[67,1],[65,71],[35,1025]] as const) {
    const count=width*height,ids=Uint32Array.from({length:count},(_,i)=>i),data=new Uint8Array(ids.buffer);
    const image:RgbaImage={width,height,data,orientation,format:"png",space:"srgb",channels:4,depth:"ushort",density:144,hasAlpha:true,exif:Uint8Array.of(1,2,3)};
    const strides=[4,1,8,32,32],memory=new Uint8Array(count*77*2+8);
    let end=0,maxRead=0,maxWrite=0;
    const storage={allocate(length:number){const position=end;end+=length;return position;},async read(position:number,length:number){maxRead=Math.max(maxRead,length);return memory.subarray(position,position+length);},async write(position:number,bytes:Uint8Array){maxWrite=Math.max(maxWrite,bytes.length);memory.set(bytes,position);}};
    const sources=strides.map(stride=>{const position=storage.allocate(count*stride);for(let i=0;i<count*stride;i++)memory[position+i]=(i*17+Math.floor(i/13))%256;return position;});
    const {data:ignored,...metadata}=image;
    const stored:StoredRgbaImage={...metadata,position:sources[0]!,storedPngIndices:{position:sources[1]!,width,height},storedData16:{position:sources[2]!,length:count*4},storedEvaluateSamples:sources[3]!,storedHueSamples:sources[4]!};
    const result=await transformStoredImage(stored,storage,{kind:"autoOrient"},new AbortController().signal);
    const expected=applyExifOrientation(image),order=new Uint32Array(expected.data.buffer,expected.data.byteOffset,count);
    const targets=[result.position,result.storedPngIndices!.position,result.storedData16!.position,result.storedEvaluateSamples!,result.storedHueSamples!];
    expect(result).toEqual({...stored,width:expected.width,height:expected.height,orientation:1,position:targets[0],storedPngIndices:{position:targets[1],width:expected.width,height:expected.height},storedData16:{position:targets[2],length:count*4},storedEvaluateSamples:targets[3],storedHueSamples:targets[4]});
    for(let plane=0;plane<strides.length;plane++) {
      const stride=strides[plane]!,bytes=new Uint8Array(count*stride);
      for(let pixel=0;pixel<count;pixel++)for(let channel=0;channel<stride;channel++) {
        const i=order[pixel]!*stride+channel;bytes[pixel*stride+channel]=(i*17+Math.floor(i/13))%256;
      }
      expect(Buffer.compare(memory.subarray(targets[plane]!,targets[plane]!+bytes.length),bytes)).toBe(0);
    }
    expect(maxRead).toBeLessThanOrEqual(4096);expect(maxWrite).toBeLessThanOrEqual(4096);
    expect(end).toBe(count*77*(orientation===1?1:2));
  }
});
