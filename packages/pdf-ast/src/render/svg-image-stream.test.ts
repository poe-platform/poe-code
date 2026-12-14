import { mkdirFusePath, readFuseDirectory } from "@poe-code/safe-fs/runtime-core";
import {trackAnonymousFiles} from "../../testing/fuse.js";
import {expect,it} from "vitest";
import {createMemoryFuseFileSystem} from "@poe-code/safe-fs";
import {PagedStorage} from "@poe-code/safe-fs/storage";
import type {PdfDisplayList,PdfEvaluatedImage} from "../ast.js";
import {decodePng,renderDisplayListToSvg} from "./raster.js";
import {encodeSvgImageChunks} from "./svg-image-stream.js";
const matrix=[13,2,3,9,7,11] as const;
it.each([undefined, 4096, 65536].flatMap(chunkBytes => [[64, 64], [65, 64], [256, 256]].map(([width, height]) => ({ chunkBytes, width: width!, height: height! }))))
  ("streams real paged pixels at $width x $height with chunk size $chunkBytes", async ({ chunkBytes, width, height }) => {
    const fs = createMemoryFuseFileSystem(); await mkdirFusePath(fs, "/scratch");
    const live = trackAnonymousFiles(fs);
    const backing = new PagedStorage({ fs, cwd: "/scratch", env: {}, signal: new AbortController().signal }, 1);
    const data = Uint8Array.from({ length: width * height * 4 }, (_, i) => i % 4 === 3 ? 255 : i * 31 % 256);
    backing.allocate(506); // Exercise reads spanning storage pages from an unaligned image offset.
    const position = backing.allocate(data.length);
    try {
      await backing.write(position, data);
      const image: PdfEvaluatedImage = { name: "Image", width, height, matrix, colorSpace: "DeviceRGB", bitsPerComponent: 8, storedRgba: { position, storage: backing } };
      const chunks = [];
      for await (const bytes of encodeSvgImageChunks(image, height, { fs, directory: "/scratch" }, chunkBytes === undefined ? {} : { chunkBytes })) {
        expect(bytes.byteLength).toBeLessThanOrEqual(chunkBytes ?? 65536);
        chunks.push(bytes);
      }
      const svg = Buffer.concat(chunks).toString();
      const payload = svg.split('href="data:image/png;base64,')[1]!.split('"')[0]!;
      const decoded = decodePng(Buffer.from(payload, "base64"));
      expect([decoded.width, decoded.height]).toEqual([width, height]);
      expect(Buffer.compare(decoded.data, data)).toBe(0);
    } finally { await backing.close(); }
    expect(live.size).toBe(0);
    expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
  });
it.each([0,1,5,468].flatMap(length=>[false,true].map(stored=>({length,stored}))))("preserves SVG image bytes length=$length stored=$stored",async({length,stored})=>{
 const data=Uint8Array.from({length},(_,i)=>i%4===3?255:i*31%256),base={name:"Image",width:13,height:9,matrix,colorSpace:"DeviceRGB",bitsPerComponent:8},image:PdfEvaluatedImage={...base,decodedRgba:data};
 const display:PdfDisplayList={pageIndex:0,width:100,height:100,rotation:0,glyphs:[],paths:[],images:[image],operations:[{kind:"image",value:image}],annotations:[]};const svg=renderDisplayListToSvg(display),expected=svg.slice(svg.indexOf("<image "),svg.indexOf("/>",svg.indexOf("<image "))+2);
 const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");let reads=0;const supplied:PdfEvaluatedImage=stored?{...base,storedRgba:{position:10,storage:{allocate(){throw Error("read only");},async write(){throw Error("read only");},async read(at,count){reads++;expect(count).toBeLessThanOrEqual(32);return data.slice(at-10,at-10+count);}}}}:image;
 const chunks=[];for await(const chunk of encodeSvgImageChunks(supplied,100,{fs:fs,directory:"/scratch"},{chunkBytes:32})){expect(chunk.buffer.byteLength).toBeLessThanOrEqual(32);chunks.push(chunk);await Promise.resolve();}expect(new TextDecoder().decode(Buffer.concat(chunks))).toBe(expected);if(stored)expect(reads).toBeGreaterThan(0);expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
});
it("does not read pixels for missing data, invalid dimensions or impossible output allowance",async()=>{const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");let reads=0;const image:PdfEvaluatedImage={name:"x",width:1,height:1,matrix,colorSpace:"DeviceRGB",bitsPerComponent:8,storedRgba:{position:0,storage:{allocate(){return 0;},async write(){},async read(){reads++;return new Uint8Array(4);}}}};const storage={fs:fs,directory:"/scratch"};await expect(encodeSvgImageChunks(image,10,storage,{maxOutputBytes:1}).next()).rejects.toThrow("limit");await expect(encodeSvgImageChunks({...image,width:Infinity},10,storage).next()).rejects.toThrow("dimension");expect(reads).toBe(0);expect((await encodeSvgImageChunks({...image,storedRgba:undefined},10,storage).next()).done).toBe(true);expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);});
it("closes PNG staging when the consumer returns during base64 output",async()=>{const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");const live=trackAnonymousFiles(fs);const image:PdfEvaluatedImage={name:"x",width:100,height:100,matrix,colorSpace:"DeviceRGB",bitsPerComponent:8,decodedRgba:new Uint8Array(40000)};const iterator=encodeSvgImageChunks(image,100,{fs:fs,directory:"/scratch"},{chunkBytes:64});for(let i=0;i<10;i++){await iterator.next();if(live.size)break;}expect(live.size).toBeGreaterThan(0);await iterator.return();expect(live.size).toBe(0);expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);});
it.each([1,2,3,4,7,31,65536])("preserves base64 boundaries with %i byte chunks",async chunkBytes=>{const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");const image:PdfEvaluatedImage={name:"x",width:2,height:2,matrix,colorSpace:"DeviceRGB",bitsPerComponent:8,decodedRgba:Uint8Array.from({length:16},(_,i)=>i*17)};const chunks=[];for await(const bytes of encodeSvgImageChunks(image,100,{fs:fs,directory:"/scratch"},{chunkBytes}))chunks.push(bytes);const actual=new TextDecoder().decode(Buffer.concat(chunks)),display:PdfDisplayList={pageIndex:0,width:100,height:100,rotation:0,glyphs:[],paths:[],images:[image],operations:[{kind:"image",value:image}],annotations:[]};expect(renderDisplayListToSvg(display)).toContain(actual);const total=Buffer.concat(chunks).length;for(const allowance of [total,total-1]){let length=0;const run=async()=>{for await(const bytes of encodeSvgImageChunks(image,100,{fs:fs,directory:"/scratch"},{chunkBytes,maxOutputBytes:allowance}))length+=bytes.length;};if(allowance===total){await run();expect(length).toBe(total);}else await expect(run()).rejects.toThrow("limit");}expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);});
it.each(["error","cancel"])("cleans staged pixels after retained source %s",async mode=>{const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");const controller=new AbortController(),reason=new Error("source failed");let reads=0;const image:PdfEvaluatedImage={name:"x",width:256,height:256,matrix,colorSpace:"DeviceRGB",bitsPerComponent:8,storedRgba:{position:0,storage:{allocate(){throw Error("read only");},async write(){throw Error("read only");},async read(_at,length){if(++reads===3){if(mode==="cancel")controller.abort(reason);throw reason;}return new Uint8Array(length);}}}};await expect(async()=>{for await(const ignored of encodeSvgImageChunks(image,100,{fs:fs,directory:"/scratch"},{chunkBytes:4096,signal:controller.signal})){void ignored;}}).rejects.toBe(reason);expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);});
it.each([256,512])("streams generated %i square pixels with bounded reads and slow output",async size=>{const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/scratch");let reads=0,pending=0,emitted=0;const image:PdfEvaluatedImage={name:"x",width:size,height:size,matrix,colorSpace:"DeviceRGB",bitsPerComponent:8,storedRgba:{position:0,storage:{allocate(){throw Error("read only");},async write(){throw Error("read only");},async read(at,length){expect(pending).toBe(0);expect(length).toBeLessThanOrEqual(4096);reads++;pending=length;await Promise.resolve();const bytes=Uint8Array.from({length},(_,i)=>(at+i)*31%256);pending=0;return bytes;}}}};for await(const bytes of encodeSvgImageChunks(image,size,{fs:fs,directory:"/scratch"},{chunkBytes:4096})){expect(pending).toBe(0);expect(bytes.buffer.byteLength).toBeLessThanOrEqual(4096);pending=bytes.length;await Promise.resolve();emitted+=bytes.length;pending=0;}expect(reads).toBe(size*size*4/4096);expect(emitted).toBeGreaterThan(100);expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);});
