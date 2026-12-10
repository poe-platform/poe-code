import assert from "node:assert/strict";
import test from "node:test";
import {createDeviceFuseFileSystem} from "../../../src/fs/devices/index.js";
const encode=(value:string)=>new TextEncoder().encode(value);

for(const name of ["null","zero","random","urandom"])test(`native ${name} validates inode handles and explicit positioned I/O`,async()=>{
  const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,encode(name));
  const fh=await fs.open(entry.ino,{special:"character",access:"readwrite"});
  try{
    for(const offset of [-1n,1n<<63n]){
      await assert.rejects(fs.read(entry.ino,fh,offset,1),{code:"EINVAL"});
      await assert.rejects(fs.write!(entry.ino,fh,offset,new Uint8Array()),{code:"EINVAL"});
    }
    for(const length of [-1,0.5,NaN,Infinity])await assert.rejects(fs.read(entry.ino,fh,0n,length),{code:"EINVAL"});
    await assert.rejects(fs.read(fs.root,fh,0n,1),{code:"EBADF"});
    await assert.rejects(fs.open(fs.root,{special:"character"}),{code:"EISDIR"});
    assert.equal(await fs.probeRead!(entry.ino,fh),"ready");
    const first=await fs.read(entry.ino,fh,999n,3);assert.equal(first.length,name==="null"?0:3);
    assert.equal((await fs.getattr(entry.ino,fh)).size,0n);
  }finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
});
