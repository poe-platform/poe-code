import {expect,it} from "vitest";
import sharp from "@poe-code/image-ast";
import { createMemoryFuseFileSystem, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/core";
import {runIdentifyCli,runSipsCli} from "./index.js";

for(const query of ["identify","sips","sdk"] as const)it(`reads only retained SVG header ranges for ${query}`,async()=>{
 const bytes=new TextEncoder().encode('<svg width="13" height="7">'+" ".repeat(1024*1024)+'</svg>'),fs=createMemoryFuseFileSystem();await writeFuseFile(fs, "/input.svg",bytes);
 let furthest=0,closed=0;
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="read")return async(...args:Parameters<typeof fs.read>)=>{furthest=Math.max(furthest,Number(args[2])+args[3]);if(args[3]>4096)throw new Error("unbounded SVG metadata read");return fs.read(...args);};
  if(key==="release")return async(...args:Parameters<typeof fs.release>)=>{closed++;return fs.release(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 if(query==="sdk")expect(await sharp("/input.svg",{filesystem}).metadata()).toEqual(await sharp(bytes).metadata());
 else{const run=query==="identify"?runIdentifyCli:runSipsCli,args=query==="identify"?["input.svg"]:["-g","all","input.svg"];expect(await run(args,{filesystem,cwd:"/"})).toEqual(await run(args,new Map([["input.svg",bytes]])));}
 expect(furthest).toBeLessThanOrEqual(4096);expect(closed).toBe(1);
});

for(const operation of ['sdk','sips','verbose'] as const)it(`renders SVG through retained input for ${operation}`,async()=>{
 const bytes=new TextEncoder().encode('<svg width="13" height="7">'+" ".repeat(32768)+'<rect width="13" height="7" fill="red"/></svg>'),fs=createMemoryFuseFileSystem();await writeFuseFile(fs, '/input.svg',bytes);
 let closed=0;
 const filesystem=new Proxy(fs,{get(target,key){
  if(key==="read")return async(...args:Parameters<typeof fs.read>)=>{if(args[3]>16384)throw new Error("unbounded SVG read");return fs.read(...args);};
  if(key==="release")return async(...args:Parameters<typeof fs.release>)=>{closed++;return fs.release(...args);};
  const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;
 }});
 if(operation==='sdk'){
  const info=await sharp('/input.svg',{filesystem}).resize(9,5).toFile('/out.png');expect(info).toMatchObject({format:'png',width:9,height:5});
  expect(await sharp(await readFuseFile(fs, '/out.png')).raw().toBuffer()).toEqual(await sharp(bytes).resize(9,5).raw().toBuffer());
 }else if(operation==='sips'){
  const result=await runSipsCli(['-s','format','png','input.svg','--out','out.png'],{filesystem,cwd:'/'});expect(result.exitCode).toBe(0);
  expect(await sharp(await readFuseFile(fs, '/out.png')).raw().toBuffer()).toEqual(await sharp(bytes).raw().toBuffer());
 }else expect(await runIdentifyCli(['-verbose','input.svg'],{filesystem,cwd:'/'})).toEqual(await runIdentifyCli(['-verbose','input.svg'],new Map([['input.svg',bytes]])));
 expect(closed).toBeGreaterThan(0);
});
