import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeTiffImage } from "./codecs/netpbm.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";
import fixture from "./fixtures/tiff/ojpeg-wang.json" with { type: "json" };
import hp from "./fixtures/tiff/ojpeg-hp.json" with { type: "json" };

import tile from "./fixtures/tiff/ojpeg-tile.json" with { type: "json" };

for(const [sample,width,height,density] of [[fixture,392,575,300],[hp,160,160,100],[tile,234,213,75]] as const){
const input=Buffer.from(sample.base64,"base64");
it("matches every native libtiff pixel across Wang, HP and table-only tiled OJPEG images",()=>{
 const image=decodeTiffImage(input);
 expect([image.width,image.height,image.density,image.orientation]).toEqual([width,height,density,1]);
 expect(createHash("sha256").update(image.data).digest("hex")).toBe(sample.nativeRgbaSha256);
});
it("decodes OJPEG with bounded backing reads and preserves source bytes",async()=>{
 const bytes=new Uint8Array(input),memory=new Uint8Array(4_000_000);let allocated=0;
 const image=await decodeTiffToStorage({size:bytes.length,async read(at,length){expect(length).toBeLessThanOrEqual(4096);return bytes.slice(at,at+length);}}, {
  allocate(length){const at=allocated;allocated+=length;expect(allocated).toBeLessThanOrEqual(memory.length);return at;},
  async read(at,length){expect(length).toBeLessThanOrEqual(4096);return memory.slice(at,at+length);},
  async write(at,data){expect(data.length).toBeLessThanOrEqual(4096);memory.set(data,at);}
 },new AbortController().signal);
 expect([image.width,image.height,image.density,image.orientation]).toEqual([width,height,density,1]);
 expect(createHash("sha256").update(memory.subarray(image.position,image.position+width*height*4)).digest("hex")).toBe(sample.nativeRgbaSha256);
 expect(bytes).toEqual(new Uint8Array(input));
});
}
it.each([0,1,600,65537])("rejects invalid interchange length %i",length=>{
 const bytes=new Uint8Array(Buffer.from(fixture.base64,"base64")),view=new DataView(bytes.buffer),ifd=view.getUint32(4,true);
 for(let i=0;i<view.getUint16(ifd,true);i++){const at=ifd+2+i*12;if(view.getUint16(at,true)===514)view.setUint32(at+8,length,true);}
 expect(()=>decodeTiffImage(bytes)).toThrow(/TIFF old-style JPEG/);
});

it.each(["range","terminator","height","strips"])("rejects invalid HP interchange %s",kind=>{
 const bytes=new Uint8Array(Buffer.from(hp.base64,"base64")),view=new DataView(bytes.buffer),ifd=view.getUint32(4);
 if(kind==="terminator")bytes[8+4608-1]=0;
 if(kind==="height")view.setUint16(15,161);
 for(let i=0;i<view.getUint16(ifd);i++){
  const at=ifd+2+i*12,tag=view.getUint16(at);
  if(kind==="range"&&tag===514)view.setUint32(at+8,bytes.length);
  if(kind==="strips"&&tag===278)view.setUint32(at+8,80);
 }
 expect(()=>decodeTiffImage(bytes)).toThrow(/TIFF old-style JPEG/);
});

it.each(["missing-table","table-range","huffman-count","sampling","process","entropy"])("rejects malformed table-only OJPEG %s in both decoders",async kind=>{
 const bytes=new Uint8Array(Buffer.from(tile.base64,"base64")),view=new DataView(bytes.buffer),ifd=view.getUint32(4);
 for(let i=0;i<view.getUint16(ifd);i++){
  const at=ifd+2+i*12,tag=view.getUint16(at),value=view.getUint32(at+8);
  if(kind==="missing-table"&&tag===519)view.setUint16(at,518);
  if(kind==="table-range"&&tag===519)view.setUint32(value,bytes.length-32);
  if(kind==="huffman-count"&&tag===520)bytes.fill(255,view.getUint32(value),view.getUint32(value)+16);
  if(kind==="sampling"&&tag===530)view.setUint16(at+8,0);
  if(kind==="process"&&tag===512)view.setUint16(at+8,2);
  if(kind==="entropy"&&tag===325)view.setUint32(at+8,100);
 }
 expect(()=>decodeTiffImage(bytes)).toThrow();
 const memory=new Uint8Array(4_000_000);let allocated=0;
 await expect(decodeTiffToStorage({size:bytes.length,async read(at,length){return bytes.slice(at,at+length);}}, {
  allocate(length){const at=allocated;allocated+=length;return at;},
  async read(at,length){return memory.slice(at,at+length);},
  async write(at,data){memory.set(data,at);}
 },new AbortController().signal)).rejects.toThrow();
});
