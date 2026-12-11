import "../tests/spill-storage.js";
import { createMemoryFuseFileSystem, writeFuseFile, mkdirFusePath, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";


for(const format of ["png","jpeg","webp","bmp","ppm","pgm","pbm","tiff"] as const)
for(const operation of ["resize","composite","channels","metadata"] as const)
it(`inspects ${format} metadata after ${operation} using retained files`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const bytes=await sharp({create:{width:31,height:23,channels:4,background:"red"}}).toFormat(format).toBuffer();
 const overlay=await sharp({create:{width:3,height:5,channels:4,background:"blue"}}).png().toBuffer();
 await writeFuseFile(fs, "/input", bytes);await writeFuseFile(fs, "/overlay", overlay);
 const guarded=new Proxy(fs,{get(target,key){if(key==="readFile"||key==="writeFile")return ()=>{throw new Error("whole-file metadata I/O forbidden");};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 const apply=(image:ReturnType<typeof sharp>,resource:string|Uint8Array)=>{
  if(operation==="resize")image.resize(19,13).gamma(1.8).rotate(90).png();
  if(operation==="composite")image.composite([{input:resource,left:1,top:2}]);
  if(operation==="channels")image.grayscale().ensureAlpha(.7);
  if(operation==="metadata")image.withMetadata({density:144,orientation:6});
  return image;
 };
 const expected=await apply(sharp(bytes),overlay).metadata();
 expect(await apply(sharp("/input",{filesystem:guarded}),"/overlay").metadata()).toEqual(expected);
});

for(const mode of ["success","write","read","cancel","close"] as const) it(`owns spilled transformed metadata handles on ${mode}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const controller=new AbortController(),failure=new Error(`injected ${mode}`);
 await mkdirFusePath(fs, "/scratch");
 const bytes=await sharp({create:{width:2053,height:129,channels:4,background:"red"}}).png().toBuffer();
 await writeFuseFile(fs, "/input.png", bytes);
 const expected=await sharp(bytes).resize(1025,97).metadata();
 let sourceHandles=0,scratchHandles=0,opens=0,reads=0,writes=0;
 const scratch=new Set<unknown>();
 const directory=await fs.lookup(fs.root,new TextEncoder().encode("scratch"));
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="readFile" || key==="writeFile") return ()=>{throw new Error("whole-file I/O forbidden");};
  if(key==="open")return async(...args:Parameters<typeof target.open>)=>{sourceHandles++;return target.open(...args);};
  if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{expect(args[0]).toBe(directory.ino);const entry=await target.createAnonymous!(...args);scratch.add(entry.fh);scratchHandles++;opens++;return entry;};
  if(key==="write")return async(...args:Parameters<NonNullable<typeof target.write>>)=>{writes++;if(writes===2&&mode==="write")throw failure;if(writes===2&&mode==="cancel")controller.abort(failure);return target.write!(...args);};
  if(key==="read")return async(...args:Parameters<typeof target.read>)=>{if(scratch.has(args[1])){reads++;if(reads===2&&mode==="read")throw failure;}return target.read(...args);};
  if(key==="release")return async(...args:Parameters<typeof target.release>)=>{if(scratch.has(args[1]))scratchHandles--;else sourceHandles--;await target.release(...args);if(scratch.has(args[1])&&mode==="close")throw failure;};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 let callbackCount=0;
 const result=sharp("/input.png",{filesystem:guarded,workingDirectory:"/scratch",signal:controller.signal}).resize(1025,97).metadata((error,value)=>{
  callbackCount++;if(mode==="success"){expect(error).toBeNull();expect(value).toEqual(expected);}else expect(error).toBe(failure);
 });
 if(mode==="success") expect(await result).toEqual(expected);else await expect(result).rejects.toBe(failure);
 await fs.forget(directory.ino,1);
 expect(callbackCount).toBe(1);expect(opens).toBe(1);expect(sourceHandles).toBe(0);expect(scratchHandles).toBe(0);
 expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
 expect(await readFuseFile(fs, "/input.png")).toEqual(bytes);
});

for(const kind of ["raw-file","raw-bytes","encoded-bytes","text","create","cached"] as const)it(`retains transformed metadata for ${kind}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const raw={width:17,height:9,channels:4 as const,depth:"ushort" as const,pageHeight:3};
 const data=new Uint8Array(17*9*8).fill(127),png=await sharp(data,{raw}).png().toBuffer();
 const text={text:"metadata text",width:17,height:9,rgba:true},create={width:17,height:9,channels:4 as const,background:"red"};
 await writeFuseFile(fs, "/input", kind==="raw-file"?data:png);
 const guarded=new Proxy(fs,{get(target,key){if(key==="readFile"||key==="writeFile"||(key==="open"&&(kind==="text"||kind==="create")))return ()=>{throw new Error("unexpected file acquisition");};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 const actual=kind==="raw-file"?sharp("/input",{raw,filesystem:guarded}):kind==="raw-bytes"?sharp(data,{raw,filesystem:guarded}):kind==="text"?sharp("/input",{text,filesystem:guarded}):kind==="create"?sharp("/input",{create,filesystem:guarded}):kind==="cached"?sharp("/input",{filesystem:fs}):sharp(png,{filesystem:guarded});
 if(kind==="cached"){await actual.toBuffer();await writeFuseFile(fs, "/input", new Uint8Array());}
 const buffered=kind.startsWith("raw")?sharp(data,{raw}):kind==="text"?sharp(undefined,{text}):kind==="create"?sharp(undefined,{create}):sharp(png);
 const expected=await buffered.resize(13,7).grayscale().metadata();
 expect(await actual.resize(13,7).grayscale().metadata()).toEqual(expected);
});

it("validates source identity after transformed metadata and closes every handle",async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const bytes=await sharp({create:{width:531,height:513,channels:4,background:"red"}}).png().toBuffer();
 await writeFuseFile(fs, "/input", bytes);let sourceClosed=0,scratchClosed=0,stats=0;
 const scratch=new Set<unknown>();
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="readFile")return ()=>{throw new Error("whole-file read forbidden");};
  if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const entry=await target.createAnonymous!(...args);scratch.add(entry.fh);return entry;};
  if(key==="getattr")return async(...args:Parameters<typeof target.getattr>)=>{const attr=await target.getattr(...args);return args[1]&&!scratch.has(args[1])&&++stats>2?{...attr,size:attr.size+1n}:attr;};
  if(key==="release")return async(...args:Parameters<typeof target.release>)=>{if(scratch.has(args[1]))scratchClosed++;else sourceClosed++;await target.release(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await expect(sharp("/input",{filesystem:guarded}).resize(17,19).metadata()).rejects.toMatchObject({code:"EAGAIN"});
 expect(sourceClosed).toBe(1);expect(scratchClosed).toBe(1);expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input"]);
});
