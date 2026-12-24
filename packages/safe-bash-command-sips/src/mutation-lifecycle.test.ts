import { defaultStorageCacheBytes } from "@poe-code/safe-fs/storage";
import {expect,it} from "vitest";
import sharp from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, createOverlayFuseFileSystem, linkFusePath, readFuseDirectory, readFuseFile, resolveFusePath, statFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import {FsError,type FuseFileHandle,type FuseInode} from "@poe-code/safe-fs/contracts";
import {runSipsCli} from "./index.js";

it("propagates pixel backing failures without publishing output",async()=>{
 const fs=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:1024,height:Math.ceil(defaultStorageCacheBytes/(1024*3))+1,channels:3,background:"blue"}}).png().toBuffer();await writeFuseFile(fs, "/in",bytes);const failure=new Error("remote scratch unavailable");let published=0;
 const filesystem=new Proxy(fs,{get(target,key){if(key==="createAnonymous")return async()=>{throw failure;};if(key==="publish")return async()=>{published++;};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 await expect(runSipsCli(["-f","horizontal","in","-o","out"],{filesystem,cwd:"/"})).rejects.toBe(failure);expect(published).toBe(0);await expect(statFusePath(fs, "/out")).rejects.toMatchObject({code:"ENOENT"});
});

for(const failureAt of [1,2])it(`does not publish when scratch ${failureAt} cannot close`,async()=>{
 const fs=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:1024,height:Math.ceil(defaultStorageCacheBytes/(1024*3))+1,channels:3,background:"blue"}}).bmp().toBuffer();await writeFuseFile(fs, "/in",bytes);const failure=new Error("scratch close failed");let opened=0,closed=0;
 const scratch=new Map<FuseFileHandle,number>();
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof fs.createAnonymous>>)=>{const entry=await fs.createAnonymous!(...args);scratch.set(entry.fh,++opened);return entry;};
  if(key==="release")return async(ino:FuseInode,fh:FuseFileHandle)=>{const id=scratch.get(fh);await fs.release(ino,fh);if(id!==undefined){closed++;if(id===failureAt)throw failure;}};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await expect(runSipsCli(["-f","horizontal","in","-o","out"],{filesystem,cwd:"/"})).rejects.toBe(failure);
 expect(opened).toBeGreaterThanOrEqual(failureAt);expect(closed).toBe(opened);await expect(statFusePath(fs, "/out")).rejects.toMatchObject({code:"ENOENT"});
});

for(const mode of ["read","changed","cancel","close","read-and-close","short"] as const)
it(`owns retained mutation input on ${mode}`,async()=>{
 const fs=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer();await writeFuseFile(fs, "/in",bytes);
 const controller=new AbortController(),failure=new Error(mode),secondary=new Error("secondary close");let closed=0,stats=0;const handles=new Set<FuseFileHandle>();
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="open")return async(...args:Parameters<typeof fs.open>)=>{const fh=await fs.open(...args);handles.add(fh);return fh;};
  if(key==="getattr")return async(...args:Parameters<typeof fs.getattr>)=>{if(args[1]&&handles.has(args[1])&&++stats===3&&mode==="changed")await writeFuseFile(fs,"/in",new Uint8Array(bytes.length).fill(42));return fs.getattr(...args);};
  if(key==="read")return async(...args:Parameters<typeof fs.read>)=>{if(handles.has(args[1])){if(mode==="read"||mode==="read-and-close")throw failure;if(mode==="cancel")controller.abort(failure);if(mode==="short")args[3]=Math.min(1,args[3]);}return fs.read(...args);};
  if(key==="release")return async(...args:Parameters<typeof fs.release>)=>{await fs.release(...args);if(handles.has(args[1])){closed++;if(mode==="close")throw failure;if(mode==="read-and-close")throw secondary;}};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 const result=runSipsCli(["-r","90","in","-o","out"],{filesystem,cwd:"/"},controller.signal);
 if(mode==="short"){expect((await result).exitCode).toBe(0);expect(await statFusePath(fs, "/out")).toMatchObject({type:"file"});}
 else{if(mode==="changed")await expect(result).rejects.toMatchObject({code:"EAGAIN"});else await expect(result).rejects.toBe(failure);await expect(statFusePath(fs, "/out")).rejects.toMatchObject({code:"ENOENT"});}
 expect(closed).toBe(1);
});

it("preserves the destination when atomic output consumption fails",async()=>{
 const fs=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer(),original=new Uint8Array([7,8,9]);await writeFuseFile(fs, "/in",bytes);await writeFuseFile(fs, "/out",original);const failure=new Error("remote publication failed");
 const filesystem=new Proxy(fs,{get(target,key){if(key==="publish")return async(...args:Parameters<NonNullable<typeof fs.publish>>)=>{for await(const chunk of args[2]){expect(chunk.byteLength).toBeGreaterThan(0);throw failure;}};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 await expect(runSipsCli(["-r","90","in","-o","out"],{filesystem,cwd:"/"})).rejects.toBe(failure);expect(await readFuseFile(fs, "/out")).toEqual(original);
});

it("refuses to replace an input changed before in-place publication",async()=>{
 const fs=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer(),replacement=new Uint8Array([7,8,9]);await writeFuseFile(fs, "/in",bytes);
 const filesystem=new Proxy(fs,{get(target,key){if(key==="publish")return async(...args:Parameters<NonNullable<typeof fs.publish>>)=>{await writeFuseFile(fs, "/in",replacement);return fs.publish!(...args);};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 await expect(runSipsCli(["-r","90","in"],{filesystem,cwd:"/"})).rejects.toMatchObject({code:"EAGAIN"});expect(await readFuseFile(fs, "/in")).toEqual(replacement);
});

for(const fail of [false,true])it(`retires native publication resources (${fail?"failure":"success"})`,async()=>{
 const fs=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer();await writeFuseFile(fs, "/in",bytes);const failure=new Error("output transfer failed");let retired=0,closed=0;
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="publish")return async(...args:Parameters<NonNullable<typeof fs.publish>>)=>{
   const source=args[2];args[2]=(async function*(){try{for await(const chunk of source){if(fail)throw failure;yield chunk;}}finally{retired++;}})();
   return fs.publish!(...args);
  };
  if(key==="release")return async(...args:Parameters<typeof fs.release>)=>{closed++;return fs.release(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 const result=runSipsCli(["-r","90","in","-o","out"],{filesystem,cwd:"/"});
 if(fail){await expect(result).rejects.toBe(failure);await expect(statFusePath(fs, "/out")).rejects.toMatchObject({code:"ENOENT"});}else{expect((await result).exitCode).toBe(0);expect(await statFusePath(fs, "/out")).toMatchObject({type:"file"});}
 expect(retired).toBe(1);expect(closed).toBe(1);
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(fail?["in"]:["in","out"]);
});

for(const inPlace of [false,true])for(const changed of [false,true])it(`uses guarded replacement when native output cannot preserve identity: inPlace=${inPlace}, changed=${changed}`,async({onTestFinished})=>{
 const fs=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer(),foreign=new Uint8Array([7,8,9]);
 await writeFuseFile(fs, "/in",bytes);if(!inPlace)await writeFuseFile(fs, "/out",bytes);
 const destination=inPlace?"/in":"/out",before=await resolveFusePath(fs, destination);let published=0;
 onTestFinished(()=>before.forget());
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="lookup")return async(...args:Parameters<typeof fs.lookup>)=>{const entry=await fs.lookup(...args);return {...entry,attr:{...entry.attr,preserveIdentityPublication:false}};};
  if(key==="getattr")return async(...args:Parameters<typeof fs.getattr>)=>({...await fs.getattr(...args),preserveIdentityPublication:false});
  if(key==="publish")return async(...args:Parameters<NonNullable<typeof fs.publish>>)=>{
   if(args[3].preserveIdentity)throw new FsError("ENOTSUP");
   expect(args[3].expected).toBeDefined();expect(args[3].expected).not.toBeNull();published++;
   if(changed)await writeFuseFile(fs, destination,foreign);
   return fs.publish!(...args);
  };
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 const result=runSipsCli(["-r","90","in",...(!inPlace?["-o","out"]:[])],{filesystem,cwd:"/"});
 if(changed){await expect(result).rejects.toMatchObject({code:"EAGAIN"});expect(await readFuseFile(fs, destination)).toEqual(foreign);}
 else{expect((await result).exitCode).toBe(0);expect(await sharp(await readFuseFile(fs, destination)).metadata()).toMatchObject({width:2,height:3});
 const after=await resolveFusePath(fs, destination);
 onTestFinished(()=>after.forget());
 expect(await fs.sameInode!(before.ino,after.ino)).toBe(false);}
 expect(published).toBe(1);expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(inPlace?["in"]:["in","out"]);
});

for(const inPlace of [false,true])it(`refuses non-preserving publication over lower hardlinks: inPlace=${inPlace}`,async()=>{
 const lower=createMemoryFuseFileSystem(),upper=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer();
 await writeFuseFile(lower, "/in",bytes);if(!inPlace)await writeFuseFile(lower, "/out",bytes);
 const destination=inPlace?"/in":"/out";await linkFusePath(lower, destination,"/alias");
 const native=createOverlayFuseFileSystem({lower,upper});let published=0;
 const filesystem=new Proxy(native,{get(target,key){
  if(key==="publish")return async(...args:Parameters<NonNullable<typeof native.publish>>)=>{published++;return native.publish!(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 try{
  await expect(runSipsCli(["-r","90","in",...(!inPlace?["-o","out"]:[])],{filesystem,cwd:"/"})).rejects.toMatchObject({code:"ENOTSUP"});
  expect(published).toBe(0);expect(await readFuseFile(lower, destination)).toEqual(bytes);expect(await readFuseFile(lower, "/alias")).toEqual(bytes);expect(await readFuseDirectory(upper, "/")).toEqual([]);
 }finally{await native.destroy();await lower.destroy();await upper.destroy();}
});
