import {expect,it} from "vitest";
import sharp from "@poe-code/image-ast";
import {MemoryFileSystem,createOverlayFileSystem} from "@poe-code/safe-fs/core";
import {FsError,type FuseFileHandle,type FuseInode,type FuseRevision} from "@poe-code/safe-fs/contracts";
import {runSipsCli} from "./index.js";

it("propagates pixel backing failures without publishing output",async()=>{
 const fs=new MemoryFileSystem(),bytes=await sharp({create:{width:513,height:1024,channels:3,background:"blue"}}).png().toBuffer();await fs.writeFile("/in",bytes);const failure=new Error("remote scratch unavailable");let published=0;
 const filesystem=new Proxy(fs.fuse!,{get(target,key){if(key==="createAnonymous")return async()=>{throw failure;};if(key==="publish")return async()=>{published++;};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 await expect(runSipsCli(["-f","horizontal","in","-o","out"],{filesystem,cwd:"/"})).rejects.toBe(failure);expect(published).toBe(0);await expect(fs.stat("/out")).rejects.toMatchObject({code:"ENOENT"});
});

for(const failureAt of [1,2])it(`does not publish when scratch ${failureAt} cannot close`,async()=>{
 const fs=new MemoryFileSystem(),bytes=await sharp({create:{width:513,height:1024,channels:3,background:"blue"}}).bmp().toBuffer();await fs.writeFile("/in",bytes);const failure=new Error("scratch close failed");let opened=0,closed=0;
 const scratch=new Map<FuseFileHandle,number>(),native=fs.fuse!;
 const filesystem=new Proxy(native,{get(target,key){
  if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof native.createAnonymous>>)=>{const entry=await native.createAnonymous!(...args);scratch.set(entry.fh,++opened);return entry;};
  if(key==="release")return async(ino:FuseInode,fh:FuseFileHandle)=>{const id=scratch.get(fh);await native.release(ino,fh);if(id!==undefined){closed++;if(id===failureAt)throw failure;}};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await expect(runSipsCli(["-f","horizontal","in","-o","out"],{filesystem,cwd:"/"})).rejects.toBe(failure);
 expect(opened).toBe(2);expect(closed).toBe(2);await expect(fs.stat("/out")).rejects.toMatchObject({code:"ENOENT"});
});

for(const mode of ["read","changed","cancel","close","read-and-close","short"] as const)
it(`owns retained mutation input on ${mode}`,async()=>{
 const fs=new MemoryFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer();await fs.writeFile("/in",bytes);
 const controller=new AbortController(),failure=new Error(mode),secondary=new Error("secondary close");let closed=0;const handles=new Set<FuseFileHandle>(),native=fs.fuse!;
 const filesystem=new Proxy(native,{get(target,key){
  if(key==="open")return async(...args:Parameters<typeof native.open>)=>{const fh=await native.open(...args);handles.add(fh);return fh;};
  if(key==="getattr")return async(...args:Parameters<typeof native.getattr>)=>{const value=await native.getattr(...args);if(args[1]&&handles.has(args[1])){if(mode==="changed")return {...value,revision:{} as FuseRevision};}return value;};
  if(key==="read")return async(...args:Parameters<typeof native.read>)=>{if(handles.has(args[1])){if(mode==="read"||mode==="read-and-close")throw failure;if(mode==="cancel")controller.abort(failure);if(mode==="short")args[3]=Math.min(1,args[3]);}return native.read(...args);};
  if(key==="release")return async(...args:Parameters<typeof native.release>)=>{await native.release(...args);if(handles.has(args[1])){closed++;if(mode==="close")throw failure;if(mode==="read-and-close")throw secondary;}};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 const result=runSipsCli(["-r","90","in","-o","out"],{filesystem,cwd:"/"},controller.signal);
 if(mode==="short"){expect((await result).exitCode).toBe(0);expect(await fs.stat("/out")).toMatchObject({type:"file"});}
 else{if(mode==="changed")await expect(result).rejects.toMatchObject({code:"EAGAIN"});else await expect(result).rejects.toBe(failure);await expect(fs.stat("/out")).rejects.toMatchObject({code:"ENOENT"});}
 expect(closed).toBe(1);
});

it("preserves the destination when atomic output consumption fails",async()=>{
 const fs=new MemoryFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer(),original=new Uint8Array([7,8,9]);await fs.writeFile("/in",bytes);await fs.writeFile("/out",original);const failure=new Error("remote publication failed");
 const native=fs.fuse!,filesystem=new Proxy(native,{get(target,key){if(key==="publish")return async(...args:Parameters<NonNullable<typeof native.publish>>)=>{for await(const chunk of args[2]){expect(chunk.byteLength).toBeGreaterThan(0);throw failure;}};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 await expect(runSipsCli(["-r","90","in","-o","out"],{filesystem,cwd:"/"})).rejects.toBe(failure);expect(await fs.readFile("/out")).toEqual(original);
});

it("refuses to replace an input changed before in-place publication",async()=>{
 const fs=new MemoryFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer(),replacement=new Uint8Array([7,8,9]);await fs.writeFile("/in",bytes);
 const native=fs.fuse!,filesystem=new Proxy(native,{get(target,key){if(key==="publish")return async(...args:Parameters<NonNullable<typeof native.publish>>)=>{await fs.writeFile("/in",replacement);return native.publish!(...args);};const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
 await expect(runSipsCli(["-r","90","in"],{filesystem,cwd:"/"})).rejects.toMatchObject({code:"EAGAIN"});expect(await fs.readFile("/in")).toEqual(replacement);
});

for(const fail of [false,true])it(`retires native publication resources (${fail?"failure":"success"})`,async()=>{
 const fs=new MemoryFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer();await fs.writeFile("/in",bytes);const failure=new Error("output transfer failed");let retired=0,closed=0;
 const native=fs.fuse!,filesystem=new Proxy(native,{get(target,key){
  if(key==="publish")return async(...args:Parameters<NonNullable<typeof native.publish>>)=>{
   const source=args[2];args[2]=(async function*(){try{for await(const chunk of source){if(fail)throw failure;yield chunk;}}finally{retired++;}})();
   return native.publish!(...args);
  };
  if(key==="release")return async(...args:Parameters<typeof native.release>)=>{closed++;return native.release(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 const result=runSipsCli(["-r","90","in","-o","out"],{filesystem,cwd:"/"});
 if(fail){await expect(result).rejects.toBe(failure);await expect(fs.stat("/out")).rejects.toMatchObject({code:"ENOENT"});}else{expect((await result).exitCode).toBe(0);expect(await fs.stat("/out")).toMatchObject({type:"file"});}
 expect(retired).toBe(1);expect(closed).toBe(1);
 expect((await fs.readdir("/")).map(entry=>entry.name).sort()).toEqual(fail?["in"]:["in","out"]);
});

for(const inPlace of [false,true])for(const changed of [false,true])it(`uses guarded replacement when native output cannot preserve identity: inPlace=${inPlace}, changed=${changed}`,async()=>{
 const fs=new MemoryFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer(),foreign=new Uint8Array([7,8,9]);
 await fs.writeFile("/in",bytes);if(!inPlace)await fs.writeFile("/out",bytes);
 const destination=inPlace?"/in":"/out",before=await fs.stat(destination),native=fs.fuse!;let published=0;
 const filesystem=new Proxy(native,{get(target,key){
  if(key==="lookup")return async(...args:Parameters<typeof native.lookup>)=>{const entry=await native.lookup(...args);return {...entry,attr:{...entry.attr,preserveIdentityPublication:false}};};
  if(key==="getattr")return async(...args:Parameters<typeof native.getattr>)=>({...await native.getattr(...args),preserveIdentityPublication:false});
  if(key==="publish")return async(...args:Parameters<NonNullable<typeof native.publish>>)=>{
   if(args[3].preserveIdentity)throw new FsError("ENOTSUP");
   expect(args[3].expected).toBeDefined();expect(args[3].expected).not.toBeNull();published++;
   if(changed)await fs.writeFile(destination,foreign);
   return native.publish!(...args);
  };
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 const result=runSipsCli(["-r","90","in",...(!inPlace?["-o","out"]:[])],{filesystem,cwd:"/"});
 if(changed){await expect(result).rejects.toMatchObject({code:"EAGAIN"});expect(await fs.readFile(destination)).toEqual(foreign);}
 else{expect((await result).exitCode).toBe(0);expect(await sharp(await fs.readFile(destination)).metadata()).toMatchObject({width:2,height:3});expect((await fs.stat(destination)).ino).not.toBe(before.ino);}
 expect(published).toBe(1);expect((await fs.readdir("/")).map(entry=>entry.name).sort()).toEqual(inPlace?["in"]:["in","out"]);
});

for(const inPlace of [false,true])it(`refuses non-preserving publication over lower hardlinks: inPlace=${inPlace}`,async()=>{
 const lower=new MemoryFileSystem(),upper=new MemoryFileSystem(),bytes=await sharp({create:{width:3,height:2,channels:3,background:"red"}}).png().toBuffer();
 await lower.writeFile("/in",bytes);if(!inPlace)await lower.writeFile("/out",bytes);
 const destination=inPlace?"/in":"/out";await lower.link(destination,"/alias");
 const native=createOverlayFileSystem({lower,upper}).fuse!;let published=0;
 const filesystem=new Proxy(native,{get(target,key){
  if(key==="publish")return async(...args:Parameters<NonNullable<typeof native.publish>>)=>{published++;return native.publish!(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 try{
  await expect(runSipsCli(["-r","90","in",...(!inPlace?["-o","out"]:[])],{filesystem,cwd:"/"})).rejects.toMatchObject({code:"ENOTSUP"});
  expect(published).toBe(0);expect(await lower.readFile(destination)).toEqual(bytes);expect(await lower.readFile("/alias")).toEqual(bytes);expect(await upper.readdir("/")).toEqual([]);
 }finally{await native.destroy();await lower.fuse!.destroy();await upper.fuse!.destroy();}
});
