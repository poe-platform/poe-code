import { expect, it } from "vitest";
import { decodeImage } from "./codecs/index.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";
import fixtures from "./fixtures/tiff/logluv.json" with { type: "json" };

// One wide row of neutral pixels; noop packets and maximum-length runs exercise
// the SGILog-specific RLE rules across the backing cache's page boundaries.
function wideTiff(): Uint8Array {
 const width=33025,strip:number[]=[];
 for(const value of [62,0,86,194])for(let x=0;x<width;){
  const count=Math.min(129,width-x);
  strip.push(0,...(count===1?[1,value]:[count+126,value]));x+=count;
 }
 const tags=[[256,width],[257,1],[258,16],[259,34676],[262,32845],[273,8],[277,3],[278,1],[279,strip.length],[339,2]],directory=8+strip.length;
 const bytes=new Uint8Array(directory+2+tags.length*12+4),view=new DataView(bytes.buffer);
 bytes.set([73,73,42,0]);view.setUint32(4,directory,true);bytes.set(strip,8);view.setUint16(directory,tags.length,true);
 tags.forEach(([tag,value],i)=>{const at=directory+2+i*12;view.setUint16(at,tag!,true);view.setUint16(at+2,4,true);view.setUint32(at+4,1,true);view.setUint32(at+8,value!,true);});
 return bytes;
}

it("decodes SGILog across backing pages with bounded reads and writes", async()=>{
 const bytes=wideTiff(),memory=new Uint8Array(2_000_000);let allocated=0,maxRead=0,maxWrite=0;
 const image=await decodeTiffToStorage({size:bytes.length,async read(at,length){expect(length).toBeLessThanOrEqual(4096);return bytes.slice(at,at+length);}}, {
  allocate(length){const at=allocated;allocated+=length;return at;},
  async read(at,length){maxRead=Math.max(maxRead,length);return memory.slice(at,at+length);},
  async write(at,data){maxWrite=Math.max(maxWrite,data.length);memory.set(data,at);}
 },new AbortController().signal);
 expect(maxRead).toBeLessThanOrEqual(4096);expect(maxWrite).toBeLessThanOrEqual(4096);
 const expected=decodeImage(bytes);
 expect(memory.slice(image.position,image.position+image.width*4)).toEqual(expected.data);
 const pixels=new Uint8Array(expected.data.length);
 for(let i=0;i<pixels.length;i+=4)pixels.set([128,128,127,255],i);
 expect(expected.data).toEqual(pixels);
});

it("preserves cancellation while decoding a SGILog byte plane", async()=>{
 const bytes=wideTiff(),memory=new Uint8Array(2_000_000),controller=new AbortController(),reason=new Error("cancel SGILog");let allocated=0;
 await expect(decodeTiffToStorage({size:bytes.length,async read(at,length){return bytes.slice(at,at+length);}}, {
  allocate(length){const at=allocated;allocated+=length;return at;},
  async read(at,length){return memory.slice(at,at+length);},
  async write(at,data){memory.set(data,at);if(at>=33025*6)controller.abort(reason);}
 },controller.signal)).rejects.toBe(reason);
});

it("rejects every truncated SGILog plane rather than reading into its TIFF directory", async()=>{
 const original=Buffer.from(fixtures[0]!.base64,"base64");
 for(let length=0;length<8;length++){
  const bytes=new Uint8Array(original);new DataView(bytes.buffer).setUint32(16+2+8*12+8,length,true);
  expect(()=>decodeImage(bytes)).toThrow("Truncated TIFF SGILog");
 }
});
