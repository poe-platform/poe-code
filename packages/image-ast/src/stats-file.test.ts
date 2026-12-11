import "../tests/spill-storage.js";
import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory, mkdirFusePath, readFuseFile } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";


const pixels=()=>Uint8Array.from({length:53*37*4},(_,i)=>(i*17+(i>>>5)*31)%256);
const operations=[
 (image:ReturnType<typeof sharp>)=>image,
 (image:ReturnType<typeof sharp>)=>image.resize(31,23).gamma(1.8,2.4).blur(0.6).sharpen().grayscale(),
 (image:ReturnType<typeof sharp>)=>image.resize(27,15).flip().rotate(90).clahe({width:3,height:3}).negate(),
 (image:ReturnType<typeof sharp>)=>image.composite([{input:"/overlay.png",left:3,top:2}]).boolean("/operand.png","or"),
];
for(const [index,operation] of operations.entries()) it(`computes file statistics through retained storage pipeline ${index}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const data=pixels();
 const bytes=await sharp(data,{raw:{width:53,height:37,channels:4}}).png().toBuffer();
 await writeFuseFile(fs, "/input.png", bytes);await writeFuseFile(fs, "/operand.png", bytes);
 await writeFuseFile(fs, "/overlay.png", await sharp({create:{width:11,height:7,channels:4,background:"red"}}).png().toBuffer());
 const expected=await operation(sharp(bytes,{filesystem:fs})).stats();
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="readFile" || key==="writeFile") return ()=>{throw new Error("whole-file I/O forbidden");};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 const image=operation(sharp("/input.png",{filesystem:guarded}));
 expect(await image.stats()).toEqual(expected);
 expect(await image.clone().stats()).toEqual(expected);
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input.png","operand.png","overlay.png"]);
});

for(const mode of ["success","write","read","cancel","close"] as const) it(`owns spilled statistics handles on ${mode}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const controller=new AbortController(),failure=new Error(`injected ${mode}`);
 await mkdirFusePath(fs, "/scratch");
 const bytes=await sharp({create:{width:2053,height:129,channels:4,background:"red"}}).png().toBuffer();
 await writeFuseFile(fs, "/input.png", bytes);
 const expected=await sharp(bytes).stats();
 let sourceHandles=0,scratchHandles=0,opens=0,reads=0,writes=0;
 const scratch=new Set<unknown>();
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="open")return async(...args:Parameters<typeof target.open>)=>{const fh=await target.open(...args);sourceHandles++;return fh;};
  if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const file=await target.createAnonymous!(...args);scratch.add(file.fh);scratchHandles++;opens++;return file;};
  if(key==="write")return async(...args:Parameters<NonNullable<typeof target.write>>)=>{writes++;if(writes===2 && mode==="write")throw failure;if(writes===2 && mode==="cancel")controller.abort(failure);return target.write!(...args);};
  if(key==="read")return async(...args:Parameters<typeof target.read>)=>{if(scratch.has(args[1]) && ++reads===2 && mode==="read")throw failure;return target.read(...args);};
  if(key==="release")return async(...args:Parameters<typeof target.release>)=>{const isScratch=scratch.delete(args[1]);if(isScratch)scratchHandles--;else sourceHandles--;await target.release(...args);if(isScratch && mode==="close")throw failure;};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 let callbackCount=0;
 const result=sharp("/input.png",{filesystem:guarded,workingDirectory:"/scratch",signal:controller.signal}).stats((error,value)=>{
  callbackCount++;if(mode==="success"){expect(error).toBeNull();expect(value).toEqual(expected);}else expect(error).toBe(failure);
 });
 if(mode==="success") expect(await result).toEqual(expected);else await expect(result).rejects.toBe(failure);
 expect(callbackCount).toBe(1);expect(opens).toBe(1);expect(sourceHandles).toBe(0);expect(scratchHandles).toBe(0);
 expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
 expect(await readFuseFile(fs, "/input.png")).toEqual(bytes);
});

for(const kind of ["raw-file","raw-bytes","text","create"] as const) it(`uses bounded statistics for ${kind}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const data=pixels(),raw={width:53,height:37,channels:4 as const};
 await writeFuseFile(fs, "/raw", data);
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="readFile" || key==="writeFile")return ()=>{throw new Error("whole-file I/O forbidden");};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 const text={text:'<span color="red">bounded stats</span>',width:73,height:39,rgba:true};
 const create={width:73,height:39,channels:4 as const,background:"blue"};
 const expected=await (kind.startsWith("raw")?sharp(data,{raw}):kind==="text"?sharp({text}):sharp({create})).stats();
 const actual=kind==="raw-file"?sharp("/raw",{raw,filesystem:guarded}):kind==="raw-bytes"?sharp(data,{raw,filesystem:guarded}):kind==="text"?sharp({text,filesystem:guarded}):sharp({create,filesystem:guarded});
 expect(await actual.stats()).toEqual(expected);
});

it("preserves explicitly cached file and resource snapshots",async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const bytes=await sharp(pixels(),{raw:{width:53,height:37,channels:4}}).png().toBuffer();
 await writeFuseFile(fs, "/input.png", bytes);await writeFuseFile(fs, "/other.png", bytes);
 const image=sharp("/input.png",{filesystem:fs}).boolean("/other.png","or");
 await image.toBuffer(); // This explicit buffering API retains its existing cache semantics.
 const expected=image.statsSync();
 await writeFuseFile(fs, "/input.png", new Uint8Array());await writeFuseFile(fs, "/other.png", new Uint8Array());
 expect(await image.stats()).toEqual(expected);expect(await image.clone().stats()).toEqual(expected);
});

it("rejects a changed retained source and closes it",async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const bytes=await sharp(pixels(),{raw:{width:53,height:37,channels:4}}).png().toBuffer();
 await writeFuseFile(fs, "/input.png", bytes);let closed=0;
 let calls=0;
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="getattr")return async(...args:Parameters<typeof target.getattr>)=>{const attr=await target.getattr(...args);return args[1] && ++calls>2?{...attr,size:attr.size+1n}:attr;};
  if(key==="release")return async(...args:Parameters<typeof target.release>)=>{closed++;await target.release(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await expect(sharp("/input.png",{filesystem:guarded}).stats()).rejects.toMatchObject({code:"EAGAIN"});
 expect(closed).toBe(1);
});

for(const format of ["png","jpeg","webp","gif","tiff","ppm","pgm","pbm","bmp"] as const) it(`preserves ${format} decoded statistics`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const bytes=await sharp(pixels(),{raw:{width:53,height:37,channels:4}}).toFormat(format).toBuffer();
 const expected=await sharp(bytes).stats();await writeFuseFile(fs, "/input", bytes);
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="readFile")return ()=>{throw new Error("whole-file I/O forbidden");};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 expect(await sharp("/input",{filesystem:guarded}).stats()).toEqual(expected);
});

it("honors the same scratch directory for retained file output",async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());await mkdirFusePath(fs, "/scratch");let opens=0;
 const guarded=new Proxy(fs,{get(target,key){
  if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{
   const scratch=await fs.lookup(fs.root,new TextEncoder().encode("scratch"));
   try {expect(args[0]).toBe(scratch.ino);}finally{await fs.forget(scratch.ino,1);}
   opens++;return target.createAnonymous!(...args);
  };
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await sharp({create:{width:2053,height:129,channels:4,background:"red"},filesystem:guarded,workingDirectory:"/scratch"}).png().toFile("/output.png");
 expect(opens).toBe(1);expect(await readFuseDirectory(fs, "/scratch")).toEqual([]);
 expect((await sharp(await readFuseFile(fs, "/output.png")).metadata()).width).toBe(2053);
});
