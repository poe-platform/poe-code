import assert from "node:assert/strict";
import test from "node:test";
import {createDeviceFuseFileSystem} from "../../../src/fs/devices/index.js";
import {resolveFusePath,readFuseDirectory,statFusePath} from "@poe-code/safe-fs/runtime-core";

const encode=(value:string)=>new TextEncoder().encode(value);
const names=["null","random","urandom","zero"] as const;

test("standalone devices expose native character identities and a fixed directory",async()=>{
  const fs=createDeviceFuseFileSystem();
  try {
    assert.equal((await fs.getattr(fs.root)).type,"directory");
    assert.deepEqual((await readFuseDirectory(fs,"/")).map(entry=>new TextDecoder().decode(entry.name)).sort(),names);
    assert.equal(new TextDecoder().decode((await fs.getpath!(fs.root)).bytes()),"/");
    for(const name of names){
      const first=await fs.lookup(fs.root,encode(name)),second=await fs.lookup(fs.root,encode(name));
      assert.equal(first.ino,second.ino);assert.equal(first.attr.type,"character");assert.equal(first.attr.size,0n);
      await fs.access(first.ino,6);await assert.rejects(fs.access(first.ino,1),{code:"EACCES"});
      await fs.forget(first.ino,2);
    }
    for(const name of ["create","mkdir","unlink","rmdir","rename","link","symlink","publish"] as const)assert.equal(fs[name],undefined);
  }finally{await fs.destroy();}
});

test("native resolution checks each path component before dot reduction",async()=>{
  const fs=createDeviceFuseFileSystem();
  try {
    for(const path of ["/./null","//null","/../null"]){const entry=await resolveFusePath(fs,path);assert.equal(entry.attr.type,"character");await entry.forget();}
    for(const path of ["/missing","/dev/null","/missing/../null","/NULL"])await assert.rejects(statFusePath(fs,path),{code:"ENOENT"});
    for(const path of ["/null/","/null/.","/null/..","/zero/../null","/random/child"])await assert.rejects(statFusePath(fs,path),{code:"ENOTDIR"});
    await assert.rejects(statFusePath(fs,"/null\0"),{code:"EINVAL"});
    await assert.rejects(readFuseDirectory(fs,"/zero"),{code:"ENOTDIR"});
  }finally{await fs.destroy();}
});

for(const name of names)test(`native ${name} reads are bounded and own their buffers`,async()=>{
  const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,encode(name));
  try{
    await assert.rejects(fs.open(entry.ino),{code:"ENOTSUP"});
    const fh=await fs.open(entry.ino,{special:"character",access:"read"});
    try{
      assert.deepEqual(await fs.read(entry.ino,fh,0n,0),new Uint8Array());
      for(const length of [1,7,65536,65537]){
        const first=await fs.read(entry.ino,fh,9n,length),before=first.slice();
        const second=await fs.read(entry.ino,fh,9n,length);
        assert.equal(first.length,name==="null"?0:Math.min(length,65536));assert.notEqual(first,second);assert.deepEqual(first,before);
        if(name==="zero")assert.deepEqual(first,new Uint8Array(first.length));
      }
      await assert.rejects(fs.write!(entry.ino,fh,0n,new Uint8Array()),{code:"EBADF"});
    }finally{await fs.release(entry.ino,fh);}
    await assert.rejects(fs.read(entry.ino,{} as never,0n,1),{code:"EBADF"});
  }finally{await fs.forget(entry.ino,1);await fs.destroy();}
});

for(const name of names)for(const length of [0,3])test(`native ${name} write and append ${length} bytes`,async()=>{
  const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,encode(name));
  const fh=await fs.open(entry.ino,{special:"character",access:"write"}),bytes=new Uint8Array(length);
  try{
    if(name==="urandom"){
      await assert.rejects(fs.write!(entry.ino,fh,9n,bytes),{code:"EPERM"});
      await assert.rejects(fs.append!(entry.ino,fh,bytes),{code:"EPERM"});
    }else{
      assert.equal(await fs.write!(entry.ino,fh,9n,bytes),length);
      assert.equal((await fs.append!(entry.ino,fh,bytes)).count,length);
    }
    assert.equal((await fs.getattr(entry.ino,fh)).size,0n);
    await assert.rejects(fs.read(entry.ino,fh,0n,0),{code:"EBADF"});
  }finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
});
