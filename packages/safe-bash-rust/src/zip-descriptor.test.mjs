import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile, renameFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { createZipDescriptor } from "./zip-descriptor.js";
import { createAdmittedFuseSource } from "safe-bash-contracts/command";

test("private ZIP leases share a retained cursor and validate owner receipts", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  await mkdirFusePath(fs, "/dev/fd", {recursive:true});
  await writeFuseFile(fs, "/dev/fd/7", Uint8Array.of(1,2,3,4));
  const reader = await createZipDescriptor(fs, 7, 0n, signal);
  try {
    await assert.rejects(reader.handles.acquire(7,["write"],signal),{code:"EBADF"});
    await assert.rejects(reader.handles.acquire(8,["read"],signal),{code:"EBADF"});
    const first = await reader.handles.acquire(7,["read","seek","stat"],signal);
    const second = await reader.handles.acquire(7,["read"],signal);
    assert.equal(first.identity,second.identity);
    assert.deepEqual((await Promise.all([first.read(1,signal),second.read(1,signal)])).map(result=>result.value[0]),[1,2]);
    assert.equal(reader.position,2n);
    await renameFusePath(fs,"/dev/fd/7","/retained");
    await writeFuseFile(fs,"/dev/fd/7",Uint8Array.of(99));
    assert.deepEqual((await first.read(1,signal)).value,Uint8Array.of(3));
    const before = await first.stat(signal);
    await first.stat(signal,before.revision);
    const source = createAdmittedFuseSource(reader.handles,7,100,()=>{throw new Error("limit");},[]);
    const opened = await source.open({access:"read",signal});
    try { assert.deepEqual(await opened.read(1n,1,{signal}),Uint8Array.of(2)); }
    finally { await opened.release(); }
    assert.equal(first.position,2);
    await setattrFusePath(fs,"/retained",{mode:0o400});
    await assert.rejects(first.stat(signal,before.revision),{code:"EAGAIN"});
    await reader.close();
    await assert.rejects(first.read(1,signal),{code:"EBADF"});
    await assert.rejects(reader.handles.acquire(7,["read"],signal),{code:"EBADF"});
  } finally { await reader.close(); await fs.destroy(); }
});

test("private ZIP cancellation drains reads and preserves the last returned position", async () => {
  const fs = createMemoryFuseFileSystem(), controller = new AbortController();
  await mkdirFusePath(fs,"/dev/fd",{recursive:true});
  await writeFuseFile(fs,"/dev/fd/7",Uint8Array.of(1,2));
  let releases = 0;
  const release = fs.release.bind(fs);
  fs.release = async (...args) => { releases++; return release(...args); };
  const reader = await createZipDescriptor(fs,7,0n,controller.signal);
  try {
    const lease = await reader.handles.acquire(7,["read"],controller.signal);
    await lease.read(1,controller.signal);
    const entered = Promise.withResolvers(), reason = new Error("stop reader");
    fs.read = async (_ino,_fh,_offset,_size,{signal}) => {
      entered.resolve();
      return new Promise((_resolve,reject)=>signal.addEventListener("abort",()=>reject(signal.reason),{once:true}));
    };
    const pending = lease.read(1,controller.signal);
    await entered.promise;
    controller.abort(reason);
    await assert.rejects(pending,error=>error===reason);
    await reader.close();
    assert.equal(reader.position,1n);
    assert.equal(releases,1);
  } finally { await reader.close(); await fs.destroy(); }
});
