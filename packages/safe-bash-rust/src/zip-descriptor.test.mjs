import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, writeFuseFile, renameFusePath, setattrFusePath } from "@poe-code/safe-fs/runtime-core";
import { createZipDescriptor } from "./zip-descriptor.js";
import { createAdmittedFuseSource } from "safe-bash-contracts/command";

test("private ZIP handle admissions stay charged until close drains pending reads", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  await mkdirFusePath(fs,"/dev/fd",{recursive:true});
  await writeFuseFile(fs,"/dev/fd/7",Uint8Array.of(1,2));
  const reader = await createZipDescriptor(fs,7,0n,signal,4,1,1);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { entered.resolve(); await resume.promise; return read(...args); };
  try {
    const admissions = await Promise.allSettled([
      reader.handles.acquire(7,["read"],signal), reader.handles.acquire(7,["read"],signal),
    ]);
    assert.equal(admissions[0].status,"fulfilled");
    assert.equal(admissions[1].status,"rejected");
    assert.equal(admissions[1].reason.code,"EMFILE");
    const lease = admissions[0].value;
    const pending = lease.read(1,signal);
    await entered.promise;
    const closing = lease.close();
    assert.equal(lease.close(),closing);
    await assert.rejects(reader.handles.acquire(7,["read"],signal),{code:"EMFILE"});
    const rejected = assert.rejects(pending,{code:"EBADF"});
    resume.resolve();
    await rejected;
    await closing;
    const replacement = await reader.handles.acquire(7,["read"],signal);
    assert.deepEqual((await replacement.read(1,signal)).value,Uint8Array.of(1));
    await reader.close();
    await assert.rejects(replacement.read(1,signal),{code:"EBADF"});
    await assert.rejects(reader.handles.acquire(7,["read"],signal),{code:"EBADF"});
  } finally { resume.resolve(); await reader.close(); await fs.destroy(); }
});

test("private ZIP pending operation limits are per lease and recover after settlement", async () => {
  const fs = createMemoryFuseFileSystem(), signal = new AbortController().signal;
  await mkdirFusePath(fs,"/dev/fd",{recursive:true});
  await writeFuseFile(fs,"/dev/fd/7",Uint8Array.of(1,2,3));
  const reader = await createZipDescriptor(fs,7,0n,signal,4,1);
  const entered = Promise.withResolvers(), resume = Promise.withResolvers();
  const read = fs.read.bind(fs);
  fs.read = async (...args) => { entered.resolve(); await resume.promise; return read(...args); };
  try {
    const first = await reader.handles.acquire(7,["read","seek","stat"],signal);
    const second = await reader.handles.acquire(7,["read"],signal);
    const pending = first.read(1,signal);
    await entered.promise;
    for (const operation of [
      () => first.read(1,signal), () => first.seek(0,signal), () => first.stat(signal),
      () => first.fileInfo(signal), () => first.seekEnd(signal),
    ]) await assert.rejects(operation(),{code:"EAGAIN"});
    const other = second.read(1,signal);
    resume.resolve();
    assert.deepEqual((await pending).value,Uint8Array.of(1));
    assert.deepEqual((await other).value,Uint8Array.of(2));
    await assert.rejects(first.read(5,signal),{code:"EINVAL"});
    assert.deepEqual((await first.read(1,signal)).value,Uint8Array.of(3));
    await first.close();
    await assert.rejects(first.read(1,signal),{code:"EBADF"});
    assert.equal(reader.position,3n);
  } finally { resume.resolve(); await reader.close(); await fs.destroy(); }
});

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
  const reader = await createZipDescriptor(fs,7,0n,controller.signal,4,1);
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
    await assert.rejects(lease.read(1,controller.signal),{code:"EAGAIN"});
    controller.abort(reason);
    await assert.rejects(pending,error=>error===reason);
    await reader.close();
    assert.equal(reader.position,1n);
    assert.equal(releases,1);
  } finally { await reader.close(); await fs.destroy(); }
});
