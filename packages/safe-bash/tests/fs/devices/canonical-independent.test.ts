import assert from "node:assert/strict";
import test from "node:test";
import {createDeviceFileSystem} from "../../../src/fs/devices/index.js";
import {createMountFuseFileSystem} from "@poe-code/safe-fs/runtime-core";
import {createMemoryFileSystem} from "@poe-code/safe-fs";
import {resolveFusePath} from "@poe-code/safe-fs/runtime-core";
const encode=(value:string)=>new TextEncoder().encode(value);

for(const reason of [false,0,"",null])test(`native device cancellation preserves ${String(reason)}`,async()=>{
  const fs=createDeviceFileSystem(),entry=await fs.lookup(fs.root,encode("zero")),fh=await fs.open(entry.ino,{special:"character",access:"readwrite"});
  const signal=AbortSignal.abort(reason);
  try{
    for(const operation of [()=>fs.lookup(fs.root,encode("zero"),{signal}),()=>fs.read(entry.ino,fh,0n,8,{signal}),()=>fs.write!(entry.ino,fh,0n,new Uint8Array(),{signal}),()=>fs.append!(entry.ino,fh,new Uint8Array(),{signal})]){
      await assert.rejects(operation,error=>{assert.equal(error,reason);return true;});
    }
    assert.deepEqual(await fs.read(entry.ino,fh,0n,8),new Uint8Array(8));
  }finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
});

test("native handles retain independent lifetime and destruction releases all handles",async()=>{
  const fs=createDeviceFileSystem(),entry=await fs.lookup(fs.root,encode("zero"));
  const first=await fs.open(entry.ino,{special:"character"}),second=await fs.open(entry.ino,{special:"character"});
  assert.notEqual(first,second);await fs.release(entry.ino,first);
  await assert.rejects(fs.read(entry.ino,first,0n,1),{code:"EBADF"});
  assert.deepEqual(await fs.read(entry.ino,second,0n,3),new Uint8Array(3));
  await fs.forget(entry.ino,1);assert.deepEqual(await fs.read(entry.ino,second,0n,1),new Uint8Array(1));
  await fs.destroy();await assert.rejects(fs.read(entry.ino,second,0n,1),{code:"EBADF"});await fs.destroy();
});

test("shared device mounts isolate readonly admission without changing handle ownership",async()=>{
  const devices=createDeviceFileSystem(),memory=createMemoryFileSystem().fuse!;
  const fs=createMountFuseFileSystem([{path:"/",core:memory,readOnly:false},{path:"/dev",core:devices,readOnly:false},{path:"/readonly",core:devices,readOnly:true}]);
  const writable=await resolveFusePath(fs,"/dev/null"),readonly=await resolveFusePath(fs,"/readonly/null");
  try{
    await assert.rejects(fs.open(readonly.ino,{special:"character",access:"write"}),{code:"EROFS"});
    const fh=await fs.open(writable.ino,{special:"character",access:"write"});
    assert.equal(await fs.write!(writable.ino,fh,0n,new Uint8Array(3)),3);await fs.release(writable.ino,fh);
  }finally{await writable.forget();await readonly.forget();await fs.destroy();await devices.destroy();await memory.destroy();}
});
