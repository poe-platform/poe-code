import { createMemoryFuseFileSystem, writeFuseFile, readFuseDirectory, readFuseFile } from "@poe-code/safe-fs/core";

import { onTestFinished, expect, it } from "vitest";
import sharp from "./index.js";

it("clones pending file inputs and reads operation paths through the same filesystem", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const png = await sharp({ create: { width: 1, height: 1, channels: 4, background: "red" } }).png().toBuffer();
  await writeFuseFile(filesystem, "/input.png", png);
  const original = sharp("/input.png", { filesystem: filesystem });
  const clone = original.clone().resize(2, 2).png();
  expect((await clone.toBuffer({ resolveWithObject: true })).info.width).toBe(2);
  expect((await original.metadata()).width).toBe(1);
  const combined = original.clone().boolean("/input.png", "and").composite([{ input: "/input.png" }]).png();
  expect(combined.getAst().find(node => node.kind === "boolean")).toMatchObject({ operand: "/input.png" });
  expect((await combined.toBuffer({ resolveWithObject: true })).info.width).toBe(1);
}, 1000);

it("streams a PNG file conversion through retained reads, caller backing and atomic publication", async () => {
  const filesystem = createMemoryFuseFileSystem();
  onTestFinished(() => filesystem.destroy());
  const bytes = await sharp({create:{width:2053,height:129,channels:4,background:"red"}}).png().toBuffer();
  await writeFuseFile(filesystem, "/input.png", bytes);
  const injected = new Proxy(filesystem,{get(target,key) {
    if(key==="readFile" || key==="writeFile") return async () => {throw new Error("whole-file image I/O");};
    const value=Reflect.get(target,key,target);
    return typeof value==="function" ? value.bind(target) : value;
  }});
  const info = await sharp("/input.png",{filesystem:injected}).png().toFile("/output.png");
  expect(info).toMatchObject({format:"png",width:2053,height:129,channels:4});
  const output=await readFuseFile(filesystem, "/output.png");
  expect((await sharp(output).raw().toBuffer()).subarray(0,4)).toEqual(Uint8Array.of(255,0,0,255));
  expect((await readFuseDirectory(filesystem, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input.png","output.png"]);
});

it("applies spatial PNG operations through caller backing without whole-file reads", async () => {
  const fs=createMemoryFuseFileSystem();
  onTestFinished(() => fs.destroy());
  const pixels=Uint8Array.from({length:1031*257*4},(_,i)=>(i*13+Math.floor(i/1031))%256);
  const bytes=await sharp(pixels,{raw:{width:1031,height:257,channels:4}}).png().toBuffer();
  await writeFuseFile(fs, "/input.png", bytes);
  const injected=new Proxy(fs,{get(target,key){
    if(key==="readFile" || key==="writeFile") return async()=>{throw new Error("whole-file image I/O");};
    const value=Reflect.get(target,key,target);
    return typeof value==="function"?value.bind(target):value;
  }});
  const expected=await sharp(bytes).flip().rotate(90).flop().extract({left:3,top:7,width:250,height:1000}).png().toBuffer();
  const info=await sharp("/input.png",{filesystem:injected}).flip().rotate(90).flop().extract({left:3,top:7,width:250,height:1000}).png().toFile("/output.png");
  const output=await readFuseFile(fs, "/output.png");
  expect(Buffer.compare(await sharp(output).raw().toBuffer(),await sharp(expected).raw().toBuffer())).toBe(0);
  expect(info).toMatchObject({width:250,height:1000,channels:4,size:output.length});
  expect((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort()).toEqual(["input.png","output.png"]);
});
