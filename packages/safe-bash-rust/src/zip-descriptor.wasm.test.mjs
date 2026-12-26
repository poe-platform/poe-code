import assert from "node:assert/strict";
import test from "node:test";
import { createRustWasmBash, RustWasmBash } from "./index.js";
import { FsError, openFuseFile, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

const options = {skip:!WebAssembly.Suspending};

for (const scope of ["constructor", "exec"]) {
  for (const maximum of [undefined, 1000, 1, 0]) {
    test(`ZIP checker admitted handle ceiling ${maximum} from ${scope}`, options, async () => {
      const limits = {maxAdmittedHandles:maximum, maxDescriptorOperations:1, maxDescriptorReadBytes:4};
      const shell = await createRustWasmBash({
        forceNative:true, cwd:"/workspace", files:{"/workspace/input":"data"},
        ...(scope === "constructor" ? {limits} : {}),
      });
      let lease, failure;
      const reads = [];
      shell.register({name:"checker", async execute(ctx) {
        try {
          const fd = Number(ctx.args[0].split("/").at(-1));
          lease = await ctx.admittedHandles.acquire(fd,["read"],ctx.signal);
          reads.push(await lease.read(4,ctx.signal));
          return {exitCode:0};
        } catch (error) {
          failure = error;
          return {exitCode:42};
        } finally { await lease?.close(); }
      }});
      try {
        const result = await shell.exec("zip -q -T -TT 'checker {}' archive.zip input", {
          signal:AbortSignal.timeout(5000), ...(scope === "exec" ? {limits} : {}),
        });
        if (maximum === 0) {
          assert.ok(failure instanceof FsError);
          assert.equal(failure.code,"EMFILE");
          assert.equal(failure.message,"EMFILE: too many open files");
          assert.equal(lease,undefined);
          assert.deepEqual(reads,[]);
          assert.notEqual(result.exitCode,0);
          assert.equal((await shell.exec("test -e archive.zip")).exitCode,1);
        } else {
          assert.equal(failure,undefined);
          assert.equal(result.exitCode,0,result.stderr+result.stdout);
          assert.deepEqual(reads,[{done:false,value:Uint8Array.of(80,75,3,4)}]);
          await assert.rejects(lease.read(1,new AbortController().signal),{code:"EBADF"});
          assert.equal((await shell.exec("unzip -p archive.zip input")).stdout,"data");
        }
        assert.equal(shell._companion,null);
        if (scope === "exec") {
          failure = undefined;
          assert.equal((await shell.exec("zip -q -T -TT 'checker {}' recovery.zip input")).exitCode,0);
          assert.equal(failure,undefined,"execution limits must not leak to the next execution");
        }
      } finally { await shell.dispose(); }
    });
  }
}

test("ZIP checker handle overrides preserve session limits, nested admissions and failed archive updates", options, async () => {
  const shell = await createRustWasmBash({forceNative:true,cwd:"/",files:{"/input":"original"}});
  shell.setLimits({maxAdmittedHandles:0});
  let escaped, failure;
  shell.register({name:"read-stage", async execute(ctx) {
    try {
      const lease = await ctx.admittedHandles.acquire(2147483647,["read"],ctx.signal);
      await lease.read(1,ctx.signal);
      // Invocation cleanup releases this admission before the parent resumes.
      return {exitCode:0};
    } catch (error) { failure = error; return {exitCode:42}; }
  }});
  shell.register({name:"checker", async execute(ctx) {
    try {
      escaped = await ctx.admittedHandles.acquire(2147483647,["read"],ctx.signal);
      const nested = await ctx.invoke("read-stage",[]);
      if (nested.exitCode !== 0) return nested;
      const replacement = await ctx.admittedHandles.acquire(2147483647,["read"],ctx.signal);
      await escaped.close();
      escaped = replacement;
      await escaped.read(1,ctx.signal);
      return {exitCode:0};
    } catch (error) { failure = error; return {exitCode:42}; }
  }});
  try {
    const command = "zip -q -T -TT checker archive.zip input";
    const created = await shell.exec(command,{limits:{maxAdmittedHandles:2}});
    assert.equal(created.exitCode,0,created.stderr+created.stdout);
    await assert.rejects(escaped.read(1,new AbortController().signal),{code:"EBADF"});
    const original = await readFuseFile(shell.fs,"/archive.zip");
    await writeFuseFile(shell.fs,"/input",new TextEncoder().encode("changed content"));
    const saturated = await shell.exec(command,{limits:{maxAdmittedHandles:1},signal:AbortSignal.timeout(5000)});
    assert.notEqual(saturated.exitCode,0);
    assert.ok(failure instanceof FsError);
    assert.equal(failure.code,"EMFILE");
    await assert.rejects(escaped.read(1,new AbortController().signal),{code:"EBADF"});
    assert.deepEqual(await readFuseFile(shell.fs,"/archive.zip"),original);
    failure = undefined;
    const rejected = await shell.exec(command,{signal:AbortSignal.timeout(5000)});
    assert.notEqual(rejected.exitCode,0);
    assert.ok(failure instanceof FsError);
    assert.equal(failure.code,"EMFILE");
    assert.deepEqual(await readFuseFile(shell.fs,"/archive.zip"),original);
    assert.equal(shell._companion,null);
  } finally { await shell.dispose(); }
});

for (const scope of ["constructor", "exec"]) {
  for (const maximum of [undefined, 1000, 1, 0]) {
    test(`ZIP checker pending operation ceiling ${maximum} from ${scope}`, options, async () => {
      const limits = {maxDescriptorOperations:maximum, maxAdmittedHandles:1, maxDescriptorReadBytes:4};
      const shell = await createRustWasmBash({
        forceNative:true, cwd:"/workspace", files:{"/workspace/input":"data"},
        ...(scope === "constructor" ? {limits} : {}),
      });
      let lease, failure;
      const reads = [];
      shell.register({name:"checker", async execute(ctx) {
        try {
          const fd = Number(ctx.args[0].split("/").at(-1));
          lease = await ctx.admittedHandles.acquire(fd,["read"],ctx.signal);
          reads.push(await lease.read(4,ctx.signal));
          reads.push(await lease.read(4,ctx.signal));
          return {exitCode:0};
        } catch (error) {
          failure = error;
          return {exitCode:42};
        } finally { await lease?.close(); }
      }});
      try {
        const result = await shell.exec("zip -q -T -TT 'checker {}' archive.zip input", {
          signal:AbortSignal.timeout(5000), ...(scope === "exec" ? {limits} : {}),
        });
        assert.ok(lease,"the operation quota must allow lease acquisition");
        if (maximum === 0) {
          assert.ok(failure instanceof FsError);
          assert.equal(failure.code,"EAGAIN");
          assert.equal(failure.message,"EAGAIN: resource temporarily unavailable");
          assert.deepEqual(reads,[]);
          assert.equal(lease.position,0);
          assert.notEqual(result.exitCode,0);
          assert.equal((await shell.exec("test -e archive.zip")).exitCode,1);
        } else {
          assert.equal(failure,undefined);
          assert.equal(result.exitCode,0,result.stderr+result.stdout);
          assert.deepEqual(reads[0],{done:false,value:Uint8Array.of(80,75,3,4)});
          assert.equal(reads[1].value.length,4);
          assert.equal(lease.position,8);
          assert.equal((await shell.exec("unzip -p archive.zip input")).stdout,"data");
        }
        await assert.rejects(lease.read(1,new AbortController().signal),{code:"EBADF"});
        assert.equal(shell._companion,null);
        if (scope === "exec") {
          failure = undefined;
          assert.equal((await shell.exec("zip -q -T -TT 'checker {}' recovery.zip input")).exitCode,0);
          assert.equal(failure,undefined,"execution limits must not leak to the next execution");
        }
      } finally { await shell.dispose(); }
    });
  }
}

test("ZIP checker operation overrides preserve session limits and failed archive updates", options, async () => {
  const shell = await createRustWasmBash({forceNative:true,cwd:"/",files:{"/input":"original"}});
  shell.setLimits({maxDescriptorOperations:0});
  let escaped, reads;
  shell.register({name:"read-stage", async execute(ctx) {
    escaped = await ctx.admittedHandles.acquire(2147483647,["read"],ctx.signal);
    reads = await Promise.allSettled([escaped.read(4,ctx.signal),escaped.read(4,ctx.signal)]);
    // Invocation cleanup owns the lease, including any rejected operations.
    return {exitCode:reads.every(read => read.status === "fulfilled") ? 0 : 42};
  }});
  shell.register({name:"checker",execute:ctx => ctx.invoke("read-stage",[])});
  try {
    const command = "zip -q -T -TT checker archive.zip input";
    const created = await shell.exec(command,{limits:{maxDescriptorOperations:2}});
    assert.equal(created.exitCode,0,created.stderr+created.stdout);
    assert.equal(escaped.position,8);
    await assert.rejects(escaped.read(1,new AbortController().signal),{code:"EBADF"});
    const original = await readFuseFile(shell.fs,"/archive.zip");
    await writeFuseFile(shell.fs,"/input",new TextEncoder().encode("changed content"));
    const saturated = await shell.exec(command,{limits:{maxDescriptorOperations:1},signal:AbortSignal.timeout(5000)});
    assert.notEqual(saturated.exitCode,0);
    assert.equal(reads[0].status,"fulfilled");
    assert.equal(reads[1].status,"rejected");
    assert.equal(reads[1].reason.code,"EAGAIN");
    assert.equal(escaped.position,4);
    await assert.rejects(escaped.read(1,new AbortController().signal),{code:"EBADF"});
    assert.deepEqual(await readFuseFile(shell.fs,"/archive.zip"),original);
    const rejected = await shell.exec(command,{signal:AbortSignal.timeout(5000)});
    assert.notEqual(rejected.exitCode,0);
    assert.equal(escaped.position,0);
    for (const read of reads) {
      assert.equal(read.status,"rejected");
      assert.ok(read.reason instanceof FsError);
      assert.equal(read.reason.code,"EAGAIN");
    }
    await assert.rejects(escaped.read(1,new AbortController().signal),{code:"EBADF"});
    assert.deepEqual(await readFuseFile(shell.fs,"/archive.zip"),original);
    assert.equal(shell._companion,null);
  } finally { await shell.dispose(); }
});

for (const scope of ["constructor", "exec"]) {
  for (const maximum of [undefined, 1000, 4, 3, 0]) {
    test(`ZIP checker descriptor read ceiling ${maximum} from ${scope}`, options, async () => {
      const limits = {maxDescriptorReadBytes:maximum, maxAdmittedHandles:1, maxDescriptorOperations:1};
      const shell = await createRustWasmBash({
        forceNative:true, cwd:"/workspace", files:{"/workspace/input":"data"},
        ...(scope === "constructor" ? {limits} : {}),
      });
      let lease, failure;
      const reads = [];
      shell.register({name:"checker", async execute(ctx) {
        try {
          const fd = Number(ctx.args[0].split("/").at(-1));
          lease = await ctx.admittedHandles.acquire(fd,["read"],ctx.signal);
          reads.push(await lease.read(4,ctx.signal));
          reads.push(await lease.read(4,ctx.signal));
          return {exitCode:0};
        } catch (error) {
          failure = error;
          return {exitCode:42};
        } finally { await lease?.close(); }
      }});
      try {
        const result = await shell.exec("zip -q -T -TT 'checker {}' archive.zip input", {
          signal:AbortSignal.timeout(5000), ...(scope === "exec" ? {limits} : {}),
        });
        assert.ok(lease, "the read quota must allow lease acquisition");
        if (maximum !== undefined && maximum < 4) {
          assert.ok(failure instanceof FsError);
          assert.equal(failure.code,"EINVAL");
          assert.equal(failure.message,"EINVAL: invalid argument");
          assert.deepEqual(reads,[]);
          assert.equal(lease.position,0);
          assert.notEqual(result.exitCode,0);
          assert.equal((await shell.exec("test -e archive.zip")).exitCode,1);
        } else {
          assert.equal(failure,undefined);
          assert.equal(result.exitCode,0,result.stderr+result.stdout);
          assert.deepEqual(reads[0],{done:false,value:Uint8Array.of(80,75,3,4)});
          assert.equal(reads[1].value.length,4);
          assert.equal(lease.position,8);
          assert.equal((await shell.exec("unzip -p archive.zip input")).stdout,"data");
        }
        await assert.rejects(lease.read(1,new AbortController().signal),{code:"EBADF"});
        assert.equal(shell._companion,null);
        if (scope === "exec") {
          failure = undefined;
          assert.equal((await shell.exec("zip -q -T -TT 'checker {}' recovery.zip input")).exitCode,0);
          assert.equal(failure,undefined,"execution limits must not leak to the next execution");
        }
      } finally { await shell.dispose(); }
    });
  }
}

test("ZIP checker read overrides preserve the session ceiling and failed archive updates", options, async () => {
  const shell = await createRustWasmBash({forceNative:true,cwd:"/",files:{"/input":"original"}});
  shell.setLimits({maxDescriptorReadBytes:0});
  let escaped, reads;
  shell.register({name:"read-stage", async execute(ctx) {
    escaped = await ctx.admittedHandles.acquire(2147483647,["read"],ctx.signal);
    reads = await Promise.allSettled([escaped.read(4,ctx.signal),escaped.read(4,ctx.signal)]);
    // Leave the lease to invocation cleanup, including rejected queued reads.
    return {exitCode:reads.every(read => read.status === "fulfilled") ? 0 : 42};
  }});
  shell.register({name:"checker",execute:ctx => ctx.invoke("read-stage",[])});
  try {
    const command = "zip -q -T -TT checker archive.zip input";
    const created = await shell.exec(command,{limits:{maxDescriptorReadBytes:4}});
    assert.equal(created.exitCode,0,created.stderr+created.stdout);
    assert.equal(escaped.position,8);
    await assert.rejects(escaped.read(1,new AbortController().signal),{code:"EBADF"});
    const original = await readFuseFile(shell.fs,"/archive.zip");
    await writeFuseFile(shell.fs,"/input",new TextEncoder().encode("changed content"));
    const rejected = await shell.exec(command,{signal:AbortSignal.timeout(5000)});
    assert.notEqual(rejected.exitCode,0);
    assert.equal(escaped.position,0);
    assert.equal(reads.length,2);
    for (const read of reads) {
      assert.equal(read.status,"rejected");
      assert.ok(read.reason instanceof FsError);
      assert.equal(read.reason.code,"EINVAL");
    }
    await assert.rejects(escaped.read(1,new AbortController().signal),{code:"EBADF"});
    assert.deepEqual(await readFuseFile(shell.fs,"/archive.zip"),original);
    assert.equal(shell._companion,null);
  } finally { await shell.dispose(); }
});

test("private ZIP checkers share leases through nested callbacks and revoke escaped readers",options,async()=>{
  const shell = new RustWasmBash({cwd:"/",files:{"/src":"data"}});
  shell.use((_ctx,next)=>next());
  let escaped, nested;
  shell.register({name:"read-stage",async execute(ctx){
    const lease = await ctx.admittedHandles.acquire(2147483647,["read"],ctx.signal);
    try { nested = (await lease.read(2,ctx.signal)).value; }
    finally { await lease.close(); }
    return {exitCode:0};
  }});
  shell.register({name:"check-stage",async execute(ctx){
    const first = await ctx.admittedHandles.acquire(2147483647,["read","seek","stat"],ctx.signal);
    const second = await ctx.admittedHandles.acquire(2147483647,["read"],ctx.signal);
    escaped = first;
    assert.equal(first.identity,second.identity);
    assert.deepEqual((await Promise.all([first.read(1,ctx.signal),second.read(1,ctx.signal)])).map(result=>result.value[0]),[80,75]);
    assert.equal((await ctx.invoke("read-stage",[])).exitCode,0);
    assert.deepEqual(nested,Uint8Array.of(3,4));
    assert.equal(first.position,4);
    const before = await first.stat(ctx.signal);
    await first.stat(ctx.signal,before.revision);
    await assert.rejects(ctx.admittedHandles.acquire(2147483647,["write"],ctx.signal),{code:"EBADF"});
    return {exitCode:0};
  }});
  try {
    const result = await shell.exec("zip -qT -TT check-stage out.zip src");
    assert.equal(result.exitCode,0,result.stderr+result.stdout);
    await assert.rejects(escaped.read(1,new AbortController().signal),{code:"EBADF"});
    assert.equal((await shell.exec("unzip -p out.zip src")).stdout,"data");
  } finally { await shell.dispose(); }
});

test("admitted child readers reenter parent filesystems under the live shared operation limit",options,async()=>{
  const shell = new RustWasmBash({cwd:"/",files:{"/data":"abcdef"}});
  let checks, expensive, cleanups = 0;
  shell.register({name:"borrow",async execute(ctx){
    const file = await openFuseFile(ctx.fs,"/data",{flag:"r",signal:ctx.signal});
    let position = 0, accepting = true;
    const handles = {async acquire(fd,rights,signal){
      signal.throwIfAborted();
      if (!accepting || fd!==9 || rights.includes("write")) throw new FsError("EBADF");
      let closed = false;
      const check = signal => {signal.throwIfAborted();if(closed||!accepting)throw new FsError("EBADF");};
      return {identity:file.ino,get position(){return position;},close:async()=>{closed=true;},
        async stat(signal,expected){check(signal);return ctx.fs.getattr(file.ino,file.fh,{signal,...(expected===undefined?{}:{expected})});},
        async fileInfo(signal){check(signal);return {seekable:true};},
        async seekEnd(signal){check(signal);return 6n;},
        async seek(offset,signal){check(signal);position=offset;},
        async read(count,signal){
          check(signal);
          for(let i=0;i<(expensive?100:2);i++){await ctx.fs.getattr(file.ino,file.fh,{signal});checks++;}
          const value=await ctx.fs.read(file.ino,file.fh,BigInt(position),count,{signal});position+=value.length;
          return {done:!value.length,value};
        },
      };
    }};
    try {return await ctx.invoke("cat",["/dev/fd/9"],{admittedHandles:handles});}
    finally {accepting=false;try {await file.release();} finally {cleanups++;}}
  }});
  try {
    checks=0;expensive=false;
    const result=await shell.exec("borrow");
    assert.deepEqual([result.exitCode,result.stdout,result.stderr],[0,"abcdef",""]);
    checks=0;expensive=true;
    await assert.rejects(shell.exec("borrow",{limits:{maxFileSystemOperations:64}}),/maxFileSystemOperations/);
    assert.ok(checks>0&&checks<64,`successful provider checks: ${checks}`);
    assert.equal(cleanups,2);
    checks=0;expensive=false;
    await assert.rejects(shell.exec("borrow",{limits:{maxOutputBytes:1}}),/maxOutputBytes/);
    assert.equal(cleanups,3);
    assert.equal((await shell.exec("true")).exitCode,0);
  } finally {await shell.dispose();}
});

test("admitted child readers preserve symlink publication admission",options,async()=>{
  const shell = new RustWasmBash({cwd:"/",files:{"/data":"payload"}});
  shell.register({name:"copy-link",async execute(ctx){
    return ctx.invoke("cp",["-P","/original","/copy"],{
      admittedHandles:{async acquire(){throw new FsError("EBADF");}},
    });
  }});
  try {
    const result = await shell.exec("ln -s data original && copy-link && readlink copy");
    assert.deepEqual(
      [result.exitCode,result.stdout,result.stderr],
      [0,"data\n",""],
    );
  } finally {await shell.dispose();}
});
