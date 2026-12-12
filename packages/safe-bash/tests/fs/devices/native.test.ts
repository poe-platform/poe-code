import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { statFusePath } from "@poe-code/safe-fs/runtime-core";
import { createDeviceFuseFileSystem } from "../../../src/fs/devices/index.js";

interface Capture {
  readonly id: string;
  readonly records: readonly Record<string, unknown>[];
}

interface Reference {
  readonly captures: readonly Capture[];
}

const reference = JSON.parse(readFileSync(new URL("./native-reference.json", import.meta.url), "utf8")) as Reference;
const receipts = new Map(reference.captures.map(capture => [capture.id, capture]));

function record(capture: string, fields: Record<string, string | number>): Record<string, unknown> {
  const candidates = receipts.get(capture)!.records.filter(row => Object.entries(fields).every(([key, value]) => row[key] === value));
  assert.equal(candidates.length, 1, `Missing or ambiguous ${capture} native record: ${JSON.stringify(fields)}`);
  return candidates[0]!;
}

function number(row: Record<string, unknown>, key: string): number {
  const value = row[key];
  assert.ok(typeof value === "number" && Number.isSafeInteger(value), `Invalid numeric native field ${key}`);
  return value;
}

const names=["null","zero","random","urandom"] as const;
for(const name of names){
  test(`frozen Darwin ${name} native inode metadata, access and read256`,async()=>{
    const fs=createDeviceFuseFileSystem(),node=`/dev/${name}`,entry=await fs.lookup(fs.root,new TextEncoder().encode(name));
    const identity=record("F",{operation:"identity",node}),read=record("F",{operation:"read",node});
    assert.equal(entry.attr.type,"character");assert.equal(entry.attr.mode,number(identity,"mode"));assert.equal(entry.attr.size,BigInt(number(identity,"size")));
    await fs.access(entry.ino,6);const fh=await fs.open(entry.ino,{special:"character",access:"readwrite"});
    try{const bytes=await fs.read(entry.ino,fh,0n,number(read,"requested"));assert.equal(bytes.length,number(read,"returned"));if(name==="null"||name==="zero")assert.deepEqual(bytes,new Uint8Array(bytes.length));}
    finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
  });
  for(const append of [false,true])test(`frozen Darwin ${name} native ${append?"append":"write"} one-byte outcome`,async()=>{
    const capture=name==="null"||name==="zero"?"B":"C",profile=append?"append":"plain";
    const observed=record(capture,{device:name,profile,operation:capture==="B"?"write-1":"write"});
    const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,new TextEncoder().encode(name)),fh=await fs.open(entry.ino,{special:"character",access:"write"});
    try{const operation=()=>append?fs.append!(entry.ino,fh,new Uint8Array([0])).then(result=>result.count):fs.write!(entry.ino,fh,0n,new Uint8Array([0]));if(number(observed,"errno")===0)assert.equal(await operation(),number(observed,capture==="B"?"result":"returned"));else await assert.rejects(operation(),{code:"EPERM"});}
    finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
  });
  for(const access of ["read","write"] as const)test(`frozen Darwin ${name} native ${access} zero-byte errors`,async()=>{
    const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,new TextEncoder().encode(name)),fh=await fs.open(entry.ino,{special:"character",access}),errors=record("D",{operation:"constants"});
    try{for(const operation of ["read","write"] as const){const observed=record("D",{device:name,profile:access==="read"?"zero-readonly":"zero-writeonly",operation:`${operation}-zero`});const run=()=>operation==="read"?fs.read(entry.ino,fh,0n,0).then(bytes=>bytes.length):fs.write!(entry.ino,fh,0n,new Uint8Array());if(number(observed,"errno")===0)assert.equal(await run(),number(observed,"returned"));else await assert.rejects(run(),{code:observed.errno===errors.EBADF?"EBADF":"EPERM"});}}
    finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
  });
  for(const requested of [65536,65537,262144])test(`frozen Darwin ${name} ${requested} bytes through bounded native reads`,async()=>{
    const observed=record("E",{operation:"read",node:`/dev/${name}`,requested,offset:-1});
    const fs=createDeviceFuseFileSystem(),entry=await fs.lookup(fs.root,new TextEncoder().encode(name)),fh=await fs.open(entry.ino,{special:"character"});let total=0;
    try{while(total<requested){const bytes=await fs.read(entry.ino,fh,BigInt(total),requested-total);assert.ok(bytes.length<=requested-total);if(!bytes.length)break;total+=bytes.length;}assert.equal(total,number(observed,"returned"));}
    finally{await fs.release(entry.ino,fh);await fs.forget(entry.ino,1);await fs.destroy();}
  });
}
for(const suffix of ["null/","zero/.","random/child","urandom/../null","virtual-bash-absent-device/../null"])test(`frozen Darwin malformed native path: ${suffix}`,async()=>{
  const observed=record("F",{operation:"malformed-lstat",path:`/dev/${suffix}`}),errors=record("F",{operation:"constants"}),code=observed.errno===errors.ENOTDIR?"ENOTDIR":"ENOENT";
  assert.equal(observed.returned,-1);const fs=createDeviceFuseFileSystem();try{await assert.rejects(statFusePath(fs,`/${suffix}`),{code});}finally{await fs.destroy();}
});
