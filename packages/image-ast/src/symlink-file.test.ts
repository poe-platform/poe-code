import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, linkFusePath, symlinkFusePath, readlinkFusePath, readFuseFile, readFuseDirectory, removeFusePath, createMountFuseFileSystem } from "@poe-code/safe-fs/core";
import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";

for(const mounted of [false,true])
for(const exists of [false,true])it(`streams through a final symlink with existing target=${exists}, mounted=${mounted}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const before=new Uint8Array([7]);
 await mkdirFusePath(fs, "/dir");if(exists){await writeFuseFile(fs, "/dir/target", before);await linkFusePath(fs, "/dir/target", "/alias");}
 await symlinkFusePath(fs, "dir/target", "/link");
 const native = mounted ? createMountFuseFileSystem([{path:"/",core:fs,readOnly:false}]) : fs;
 if (mounted) onTestFinished(() => native.destroy());
 const filesystem=new Proxy(native,{get(target,key){
  if(key==="readFile"||key==="writeFile")return ()=>{throw new Error("buffered I/O forbidden");};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await sharp({create:{width:17,height:11,channels:4,background:"red"},filesystem}).png().toFile("/link");
 expect(await readlinkFusePath(fs, "/link")).toBe("dir/target");
 const output=await readFuseFile(fs, "/dir/target");expect((await sharp(output).metadata()).width).toBe(17);
 if(exists)expect(await readFuseFile(fs, "/alias")).toEqual(output);
 expect((await readFuseDirectory(fs, "/dir")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["target"]);
});

it("refuses symlink retargeting at publication without changing either target",async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const before=new Uint8Array([7]);
 await writeFuseFile(fs, "/target", before);await writeFuseFile(fs, "/other", before);await symlinkFusePath(fs, "target", "/link");
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="readFile"||key==="writeFile")return ()=>{throw new Error("buffered I/O forbidden");};
  if(key==="publish")return async(...args:Parameters<NonNullable<typeof fs.publish>>)=>{await removeFusePath(fs, "/link");await symlinkFusePath(fs, "other", "/link");return fs.publish!(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await expect(sharp({create:{width:17,height:11,channels:4,background:"red"},filesystem}).png().toFile("/link")).rejects.toMatchObject({code:"EAGAIN"});
 expect(await readFuseFile(fs, "/target")).toEqual(before);expect(await readFuseFile(fs, "/other")).toEqual(before);
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["link","other","target"]);
});

for(const cancel of [false,true])it(`cleans symlink staging after publication failure, cancel=${cancel}`,async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const controller=new AbortController(),reason=new Error("publisher failed"),before=new Uint8Array([7]);
 await writeFuseFile(fs, "/target", before);await symlinkFusePath(fs, "target", "/link");
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="publish")return async()=>{if(cancel)controller.abort(reason);throw reason;};
  if(key==="readFile"||key==="writeFile")return ()=>{throw new Error("buffered I/O forbidden");};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 await expect(sharp({create:{width:17,height:11,channels:4,background:"red"},filesystem,signal:controller.signal}).png().toFile("/link")).rejects.toBe(reason);
 expect(await readFuseFile(fs, "/target")).toEqual(before);expect(await readlinkFusePath(fs, "/link")).toBe("target");
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["link","target"]);
});

it("rejects input/output aliases through a final symlink",async()=>{
 const fs=createMemoryFuseFileSystem();
 onTestFinished(() => fs.destroy());
 const bytes=await sharp({create:{width:17,height:11,channels:4,background:"red"}}).png().toBuffer();
 await writeFuseFile(fs, "/input", bytes);await symlinkFusePath(fs, "input", "/link");
 await expect(sharp("/input",{filesystem:fs}).png().toFile("/link")).rejects.toThrow("Cannot use same file for input and output");
 expect(await readFuseFile(fs, "/input")).toEqual(bytes);
});
