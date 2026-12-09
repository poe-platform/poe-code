import {StoredSipsImages} from "./stored-image-backend.js";
import {expect,it,vi,afterEach} from "vitest";
import sharp,{decodeImage} from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseDirectory, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import {runSipsCli,runIdentifyCli} from "./index.js";

afterEach(()=>{vi.restoreAllMocks();vi.unstubAllGlobals();});

for(const args of [["-s","format","png"],["-r","90","-s","format","png"],["--resampleWidth","9","-s","format","png"]])it(`retains PDF conversion ${args.join(" ")}`,async()=>{
 const bytes=sharp({create:{width:23,height:17,channels:4,background:"red"}}).toFormat("pdf").toBufferSync(),fs=createMemoryFuseFileSystem();await writeFuseFile(fs, "/in.pdf",bytes);
 const files=new Map([["in.pdf",bytes]]),argv=[...args,"in.pdf","-o","out.png"],expected=await runSipsCli(argv,files);
 vi.spyOn(StoredSipsImages.prototype,"materialize").mockRejectedValue(new Error("buffered PDF fallback"));
 expect(await runSipsCli(argv,{filesystem:fs,cwd:"/"})).toEqual(expected);expect(expected.exitCode).toBe(0);
 expect(decodeImage(await readFuseFile(fs, "/out.png"))).toEqual(decodeImage(files.get("out.png")!));
 expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["in.pdf","out.png"]);
});

it("computes PDF identify statistics from retained pixels",async()=>{
 const pdf=sharp({create:{width:23,height:17,channels:4,background:"red"}}).toFormat("pdf").toBufferSync(),bytes=new Uint8Array(pdf.length+200000).fill(32);bytes.set(pdf);
 const fs=createMemoryFuseFileSystem();await writeFuseFile(fs, "/in.pdf",bytes);
 const expected=await runIdentifyCli(["-verbose","in.pdf"],new Map([["in.pdf",bytes]]));
 const Native=Uint8Array;vi.stubGlobal("Uint8Array",new Proxy(Native,{construct(target,args){if(args[0]===bytes.length)throw Error("whole PDF allocation");return Reflect.construct(target,args);}}));
 let largest=0;
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="read")return async(...args:Parameters<typeof fs.read>)=>{largest=Math.max(largest,args[3]);return fs.read(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 expect(await runIdentifyCli(["-verbose","in.pdf"],{filesystem,cwd:"/"})).toEqual(expected);
 expect(largest).toBeGreaterThan(0);expect(largest).toBeLessThanOrEqual(65536);expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name))).toEqual(["in.pdf"]);
});
