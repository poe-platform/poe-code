import {expect,it} from "vitest";
import sharp from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, createMountFuseFileSystem, linkFusePath, readFuseDirectory, readFuseFile, readlinkFusePath, removeFusePath, symlinkFusePath, writeFuseFile } from "@poe-code/safe-fs/core";
import {runSipsCli} from "./index.js";

for(const mounted of [false,true])
for(const mode of ["in-place","existing","missing"] as const)it(`streams Sips mutation through ${mode} symlinks, mounted=${mounted}`,async()=>{
 const fs=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:17,height:11,channels:4,background:"red"}}).png().toBuffer();
 await writeFuseFile(fs, "/input",bytes);if(mode!=="missing"){await writeFuseFile(fs, "/target",bytes);await linkFusePath(fs, "/target","/alias");}await symlinkFusePath(fs, "target","/link");
 const filesystem=mounted?createMountFuseFileSystem([{path:"/",core:fs,readOnly:false}]):fs;
 const args=mode==="in-place"?["-r","90","link"]:["-r","90","input","-o","link"];
 expect((await runSipsCli(args,{filesystem,cwd:"/"})).exitCode).toBe(0);
 expect(await readlinkFusePath(fs, "/link")).toBe("target");const result=await readFuseFile(fs, "/target");expect((await sharp(result).metadata()).width).toBe(11);
 if(mode!=="missing")expect(await readFuseFile(fs, "/alias")).toEqual(result);
});

it("binds the in-place link before reading its pixels",async()=>{
 const fs=createMemoryFuseFileSystem(),bytes=await sharp({create:{width:17,height:11,channels:4,background:"red"}}).png().toBuffer();
 await writeFuseFile(fs, "/target",bytes);await writeFuseFile(fs, "/other",bytes);await symlinkFusePath(fs, "target","/link");
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="open")return async(...args:Parameters<typeof fs.open>)=>{const result=await fs.open(...args);await removeFusePath(fs, "/link");await symlinkFusePath(fs, "other","/link");return result;};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await expect(runSipsCli(["-r","90","link"],{filesystem,cwd:"/"})).rejects.toMatchObject({code:"EAGAIN"});
 expect(await readFuseFile(fs, "/target")).toEqual(bytes);expect(await readFuseFile(fs, "/other")).toEqual(bytes);
});

for(const cancel of [false,true])it(`cleans in-place staging after failure, cancel=${cancel}`,async()=>{
 const fs=createMemoryFuseFileSystem(),controller=new AbortController(),reason=new Error("publisher failed"),bytes=await sharp({create:{width:17,height:11,channels:4,background:"red"}}).png().toBuffer();
 await writeFuseFile(fs, "/target",bytes);await symlinkFusePath(fs, "target","/link");
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="publish")return async()=>{if(cancel)controller.abort(reason);throw reason;};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await expect(runSipsCli(["-r","90","link"],{filesystem,cwd:"/"},controller.signal)).rejects.toBe(reason);
 expect(await readFuseFile(fs, "/target")).toEqual(bytes);expect(await readlinkFusePath(fs, "/link")).toBe("target");
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["link","target"]);
});
