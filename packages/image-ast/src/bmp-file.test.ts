import { createMemoryFuseFileSystem, writeFuseFile, readFuseFile, readFuseDirectory } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";

const formats=["png","ppm","pgm","pbm","bmp"] as const;
it.each(formats.flatMap(input=>formats.filter(output=>input==="bmp"||output==="bmp").map(output=>({input,output}))))("converts $input to $output through retained caller storage",async({input,output})=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const pixels=Uint8Array.from({length:37*29*4},(_,i)=>i*43%256),bytes=sharp(pixels,{raw:{width:37,height:29,channels:4}}).toFormat(input).toBufferSync();
 await writeFuseFile(fs, "/in", bytes);
 const guarded=new Proxy(fs,{get(target,key){if(key==="readFile"||key==="writeFile")return()=>{throw new Error("whole-file I/O forbidden");};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 const pipeline=(image:ReturnType<typeof sharp>)=>image.resize(19,13).flip().rotate(17).toFormat(output);
 const expected=pipeline(sharp(bytes)).toBufferWithObjectSync(),info=await pipeline(sharp("/in",{filesystem:guarded})).toFile("/out");
 const actual=await readFuseFile(fs, "/out");expect(info).toEqual({...expected.info,size:actual.length});
 expect(Buffer.compare(sharp(actual).raw().toBufferSync(),sharp(expected.data).raw().toBufferSync())).toBe(0);
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["in","out"]);
});
it("reads BMP composite resources through the parent filesystem",async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const input=sharp({create:{width:17,height:13,channels:4,background:"red"}}).png().toBufferSync(),extra=sharp({create:{width:5,height:7,channels:3,noise:{type:"gaussian"}}}).toFormat("bmp").toBufferSync();
 await writeFuseFile(fs, "/in", input);await writeFuseFile(fs, "/overlay", extra);
 const guarded=new Proxy(fs,{get(target,key){if(key==="readFile"||key==="writeFile")return()=>{throw new Error("whole-file I/O forbidden");};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 const expected=sharp(input).composite([{input:extra,tile:true}]).png().toBufferSync();
 await sharp("/in",{filesystem:guarded}).composite([{input:"/overlay",tile:true}]).png().toFile("/out");
 expect(Buffer.compare(sharp(await readFuseFile(fs, "/out")).raw().toBufferSync(),sharp(expected).raw().toBufferSync())).toBe(0);
});
