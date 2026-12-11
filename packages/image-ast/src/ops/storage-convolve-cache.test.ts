import {expect,it} from "vitest";
import {createMemoryFuseFileSystem,readFuseDirectory} from "@poe-code/safe-fs/core";
import {PagedStorage,PagedStorageCache} from "@poe-code/safe-fs/storage";
import {decodeNetpbmToStorage,encodeNetpbmFromStorage} from "../codecs/netpbm-storage.js";
import {transformStoredImage} from "./storage.js";

it.each([
  {width:1024,height:64,kernelHeight:31,pages:undefined},
  {width:1024,height:64,kernelHeight:33,pages:undefined},
  {width:1024,height:35,kernelHeight:33,pages:1},
  {width:259,height:5,kernelHeight:3,pages:1}
])("streams convolution without a row-cache cliff (%j)",async({width,height,kernelHeight,pages})=>{
  const fs=createMemoryFuseFileSystem(),signal=new AbortController().signal,cache=new PagedStorageCache(pages);
  const storage=new PagedStorage({fs,cwd:"/",env:{},signal},pages,cache);
  const header=new TextEncoder().encode(`P6\n${width} ${height}\n255\n`);
  const rgb=Uint8Array.from({length:width*height*3},(_,i)=>(i*43+Math.floor(i/7))%256);
  const input=new Uint8Array(header.length+rgb.length);input.set(header);input.set(rgb,header.length);
  try {
    const source=await decodeNetpbmToStorage({size:input.length,read:async(position,length)=>input.subarray(position,position+length)},storage,signal);
    let reads=0,bytes=0;
    const read=storage.read.bind(storage);
    storage.read=async(position,length,options)=>{reads++;bytes+=length;return read(position,length,options);};
    const output=await transformStoredImage(source,storage,{kind:"convolve",width:3,height:kernelHeight,kernel:Array(3*kernelHeight).fill(1),scale:3*kernelHeight,offset:0},signal);
    const transformReads=reads,transformBytes=bytes;
    // Independent clamped RGB oracle, including all four image boundaries.
    const expected=new Uint8Array(rgb.length),radius=Math.floor(kernelHeight/2);
    for(let y=0;y<height;y++)for(let x=0;x<width;x++)for(let c=0;c<3;c++) {
      let sum=0;
      for(let dy=-radius;dy<=radius;dy++)for(let dx=-1;dx<=1;dx++) {
        const sy=Math.max(0,Math.min(height-1,y+dy)),sx=Math.max(0,Math.min(width-1,x+dx));
        sum+=rgb[(sy*width+sx)*3+c]!;
      }
      expected[(y*width+x)*3+c]=Math.trunc(Math.fround(sum/(3*kernelHeight)));
    }
    const encoded=new Uint8Array(input.length);let offset=0;
    for await(const chunk of encodeNetpbmFromStorage(output,storage,signal,"ppm")) {encoded.set(chunk,offset);offset+=chunk.length;}
    expect(offset).toBe(input.length);
    expect(Buffer.compare(encoded.subarray(header.length),expected)).toBe(0);
    expect(output.position).not.toBe(source.position);
    expect(cache.residentBytes).toBeLessThanOrEqual((pages??512)*16384);
    const original=new Uint8Array(input.length);offset=0;
    for await(const chunk of encodeNetpbmFromStorage(source,storage,signal,"ppm")) {original.set(chunk,offset);offset+=chunk.length;}
    expect(Buffer.compare(original,input)).toBe(0);
    // A strip may touch two pages per source row; reads must scale with strips,
    // not output pixels, even when the kernel exceeds the pixel cache's rows.
    expect(transformReads).toBeLessThanOrEqual(height*Math.ceil(width/256)*(kernelHeight+1)*2);
    expect(transformBytes).toBeLessThanOrEqual(transformReads*4096);
  } finally {await storage.close();expect(await readFuseDirectory(fs,"/")).toEqual([]);await fs.destroy();}
});
