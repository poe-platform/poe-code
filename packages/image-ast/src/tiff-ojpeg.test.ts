import { createHash } from "node:crypto";
import { expect, it } from "vitest";
import { decodeTiffImage } from "./codecs/netpbm.js";
import { decodeTiffToStorage } from "./codecs/tiff-input-storage.js";
import fixture from "./fixtures/tiff/ojpeg-wang.json" with { type: "json" };

const input=Buffer.from(fixture.base64,"base64");
it("matches every native libtiff pixel across all 24 Wang OJPEG strips",()=>{
 const image=decodeTiffImage(input);
 expect([image.width,image.height,image.density,image.orientation]).toEqual([392,575,300,1]);
 expect(createHash("sha256").update(image.data).digest("hex")).toBe(fixture.nativeRgbaSha256);
});
it("decodes OJPEG with bounded backing reads and preserves source bytes",async()=>{
 const bytes=new Uint8Array(input),memory=new Uint8Array(4_000_000);let allocated=0;
 const image=await decodeTiffToStorage({size:bytes.length,async read(at,length){expect(length).toBeLessThanOrEqual(4096);return bytes.slice(at,at+length);}}, {
  allocate(length){const at=allocated;allocated+=length;expect(allocated).toBeLessThanOrEqual(memory.length);return at;},
  async read(at,length){expect(length).toBeLessThanOrEqual(4096);return memory.slice(at,at+length);},
  async write(at,data){expect(data.length).toBeLessThanOrEqual(4096);memory.set(data,at);}
 },new AbortController().signal);
 expect([image.width,image.height,image.density,image.orientation]).toEqual([392,575,300,1]);
 expect(createHash("sha256").update(memory.subarray(image.position,image.position+392*575*4)).digest("hex")).toBe(fixture.nativeRgbaSha256);
 expect(bytes).toEqual(new Uint8Array(input));
});
it.each([0,1,600,65537])("rejects invalid interchange length %i",length=>{
 const bytes=new Uint8Array(input),view=new DataView(bytes.buffer),ifd=view.getUint32(4,true);
 for(let i=0;i<view.getUint16(ifd,true);i++){const at=ifd+2+i*12;if(view.getUint16(at,true)===514)view.setUint32(at+8,length,true);}
 expect(()=>decodeTiffImage(bytes)).toThrow(/TIFF old-style JPEG/);
});
