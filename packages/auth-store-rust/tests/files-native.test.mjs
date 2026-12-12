import { readFuseFile, statFusePath, writeFuseFile, mkdirFusePath, symlinkFusePath, rmdirFusePath } from "@poe-platform/safe-fs/runtime-core";
import assert from "node:assert/strict";
import { test } from "node:test";
import { memory as createMemory } from "./native-memory.mjs";
import * as own from "../dist/index.js";
process.env.TSX_DISABLE_CACHE="1";
const { tsImport } = await import("tsx/esm/api");
const reference=await tsImport("../../auth-store/src/index.ts",import.meta.url);
function memory(){return createMemory();}
const path="/home/test/.app/credentials.enc";
function config(fs){return {fs,filePath:path,salt:"file-stability-v1",getMachineIdentity:()=>({hostname:"host",username:"user"})};}
test("credential permissions, random IVs, tamper rejection and missing documents match",async()=> {
  for(const factory of [reference,own]) {
    const fs=memory();const store=new factory.EncryptedFileStore(config(fs));
    assert.equal(await store.get(),null);await store.set("secret");
    const first=await readFuseFile(fs, path).then(bytes => new TextDecoder().decode(bytes));assert.equal((await statFusePath(fs, path)).mode&0o777,0o600);
    await store.set("secret");assert.notEqual(await readFuseFile(fs, path).then(bytes => new TextDecoder().decode(bytes)),first);
    for(const body of ["not json","[]","{}",'{"version":2,"iv":"a","authTag":"b","ciphertext":"c"}',JSON.stringify({...JSON.parse(first),authTag:Buffer.alloc(16).toString("base64")}),JSON.stringify({...JSON.parse(first),iv:"a"})]) {
      await writeFuseFile(fs, path, new TextEncoder().encode(body));assert.equal(await store.get(),null);
    }
    await store.delete();await store.delete();assert.equal(await store.get(),null);
  }
});
test("file and ancestor symlinks are refused without modifying outside state",async()=> {
  for(const factory of [reference,own]) for(const location of ["file","parent","defaultAncestor"]) {
    const fs=memory();await mkdirFusePath(fs, "/home/test/.app", {recursive:true});await mkdirFusePath(fs, "/outside/subdir", {recursive:true});await writeFuseFile(fs, "/outside/sentinel", new TextEncoder().encode("outside"));
    let input=config(fs);
    if(location==="file")await symlinkFusePath(fs, "/outside/sentinel", path);
    if(location==="parent"){await rmdirFusePath(fs, "/home/test/.app");await symlinkFusePath(fs, "/outside", "/home/test/.app");}
    if(location==="defaultAncestor") {await symlinkFusePath(fs, "/outside", "/home/test/.poe-code");input={...input,filePath:undefined,defaultDirectory:".poe-code/mcp-oauth",getHomeDirectory:()=>"/home/test"};}
    const store=new factory.EncryptedFileStore(input);
    for(const operation of ["get","set","delete"])await assert.rejects(store[operation]("secret"),/symbolic link/);
    assert.equal(await readFuseFile(fs, "/outside/sentinel").then(bytes => new TextDecoder().decode(bytes)),"outside");
  }
});
test("operating-system first path segment remains usable when symlinked",async()=> {
  for(const factory of [reference,own]) {
    const fs=memory();await mkdirFusePath(fs, "/private/var/tmp/home/.app", {recursive:true});await symlinkFusePath(fs, "/private/var", "/var");
    const store=new factory.EncryptedFileStore({...config(fs),filePath:"/var/tmp/home/.app/credentials.enc"});await store.set("secret");assert.equal(await store.get(),"secret");
  }
});
test("failed temporary writes, permission hardening and rename preserve the old credential",async()=> {
  for(const factory of [reference,own]) for(const failure of ["write","setattr","rename"]) {
    const fs=memory();const initial=new factory.EncryptedFileStore(config(fs));await initial.set("old");const before=await readFuseFile(fs, path).then(bytes => new TextDecoder().decode(bytes));let temporary;
    const injected={...fs,
      create: async (...args) => { temporary = `/home/test/.app/${new TextDecoder().decode(args[1])}`; return fs.create(...args); },
      [failure]: async (...args) => { if(failure==="write") await fs.write(...args); throw new Error("injected "+failure); }
    };
    const store=new factory.EncryptedFileStore(config(injected));await assert.rejects(store.set("new"),new RegExp("injected "+failure));
    assert.equal(await readFuseFile(fs, path).then(bytes => new TextDecoder().decode(bytes)),before);assert.equal(await initial.get(),"old");await assert.rejects(statFusePath(fs, temporary, { followFinal: false }),error=>error.code==="ENOENT");
  }
});
test("colliding temporary symlinks are neither followed nor removed",async()=> {
  for(const factory of [reference,own]) {
    const fs=memory();await mkdirFusePath(fs, "/home/test/.app", {recursive:true});await writeFuseFile(fs, "/outside", new TextEncoder().encode("sentinel"));let temporary;
    const injected={...fs,async create(...args){
      temporary=`/home/test/.app/${new TextDecoder().decode(args[1])}`;
      const link=await fs.symlink(args[0],args[1],new TextEncoder().encode("/outside"));
      await fs.forget(link.ino,1);
      return fs.create(...args);
    }};
    const store=new factory.EncryptedFileStore(config(injected));await assert.rejects(store.set("new"));
    assert.equal(await readFuseFile(fs, "/outside").then(bytes => new TextDecoder().decode(bytes)),"sentinel");assert.equal((await statFusePath(fs, temporary, { followFinal: false })).type === "symlink",true);await assert.rejects(statFusePath(fs, path, { followFinal: false }),error=>error.code==="ENOENT");
  }
});
test("failed identities can retry and a different machine cannot decrypt credentials",async()=> {
  for(const factory of [reference,own]) {
    const fs=memory();let attempts=0;const store=new factory.EncryptedFileStore({...config(fs),getMachineIdentity:()=>{if(attempts++===0)throw new Error("identity unavailable");return {hostname:"host",username:"user"};}});
    await assert.rejects(store.set("secret"),/identity unavailable/);await store.set("secret");assert.equal(await store.get(),"secret");assert.equal(attempts,2);
    const foreign=new factory.EncryptedFileStore({...config(fs),getMachineIdentity:()=>({hostname:"other",username:"user"})});assert.equal(await foreign.get(),null);
  }
});
test("inherited document and filesystem error fields do not bypass storage policy",async()=> {
  const keys=["version","iv","authTag","ciphertext","code"];
  const originals=new Map(keys.map(key=>[key,Object.getOwnPropertyDescriptor(Object.prototype,key)]));
  try {
    for(const [key,value] of Object.entries({version:1,iv:"a",authTag:"b",ciphertext:"c",code:"ENOENT"}))Object.defineProperty(Object.prototype,key,{value,writable:true,configurable:true});
    for(const factory of [reference,own]) {
      const fs=memory();await mkdirFusePath(fs, "/home/test/.app", {recursive:true});await writeFuseFile(fs, path, new TextEncoder().encode("{}"));assert.equal(await new factory.EncryptedFileStore(config(fs)).get(),null);
      const denied={...fs,read:async()=>{throw new Error("read denied");}};await assert.rejects(new factory.EncryptedFileStore(config(denied)).get(),/read denied/);
    }
  } finally {for(const [key,descriptor] of originals){if(descriptor)Object.defineProperty(Object.prototype,key,descriptor);else delete Object.prototype[key];}}
});
