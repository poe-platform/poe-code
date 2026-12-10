import assert from "node:assert/strict";
import test from "node:test";
import {createDeviceFuseFileSystem} from "../../../src/fs/devices/index.js";
const encode=(value:string)=>new TextEncoder().encode(value);

for(const name of ["random","urandom"])test(`native ${name} uses bounded secure entropy on demand`,async context=>{
  const calls:number[]=[];
  context.mock.method(globalThis.crypto,"getRandomValues",(bytes:Uint8Array)=>{calls.push(bytes.length);return bytes.fill(calls.length);});
  const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,encode(name)),fh=await fs.open(entry.ino,{special:"character"});
  try{
    assert.deepEqual(calls,[]);assert.deepEqual(await fs.read(entry.ino,fh,0n,0),new Uint8Array());assert.deepEqual(calls,[]);
    const first=await fs.read(entry.ino,fh,0n,65537);assert.equal(first.length,65536);assert.ok(first.every(byte=>byte===1));assert.deepEqual(calls,[65536]);
    const tail=await fs.read(entry.ino,fh,65536n,1);assert.deepEqual(tail,Uint8Array.of(2));
    await Promise.resolve();assert.deepEqual(calls,[65536,1]);
    const second=await fs.read(entry.ino,fh,500n,7);assert.ok(second.every(byte=>byte===3));assert.ok(first.every(byte=>byte===1));assert.deepEqual(tail,Uint8Array.of(2));
    assert.deepEqual(calls,[65536,1,7]);
  }finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
});

for(const reason of [false,0,""])test(`native entropy cancellation ${String(reason)} outranks provider failure`,async context=>{
  const controller=new AbortController(),failure=new Error("entropy unavailable");
  context.mock.method(globalThis.crypto,"getRandomValues",()=>{controller.abort(reason);throw failure;});
  const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,encode("random")),fh=await fs.open(entry.ino,{special:"character"});
  try{await assert.rejects(fs.read(entry.ino,fh,0n,7,{signal:controller.signal}),error=>{assert.equal(error,reason);return true;});}
  finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
});

test("native entropy failures retain cause and never substitute bytes",async context=>{
  const reason=new Error("secure entropy failed");context.mock.method(globalThis.crypto,"getRandomValues",()=>{throw reason;});
  const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,encode("random")),fh=await fs.open(entry.ino,{special:"character"});
  try{await assert.rejects(fs.read(entry.ino,fh,0n,8),error=>{assert.equal((error as {code:string}).code,"EIO");assert.equal((error as Error).cause,reason);return true;});}
  finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
});

test("native endless reads yield to cancellation and release admitted handles",async()=>{
  const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,encode("zero")),fh=await fs.open(entry.ino,{special:"character"});
  const controller=new AbortController(),reason=new Error("stop endless input");let count=0;
  const timer=setTimeout(()=>controller.abort(reason),0);
  try{await assert.rejects(async()=>{while(true){await fs.read(entry.ino,fh,0n,1024,{signal:controller.signal});count++;}},error=>error===reason);assert.ok(count<1000);}
  finally{clearTimeout(timer);await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
});
