import assert from "node:assert/strict";
import test from "node:test";
import { RustWasmBash } from "./index.js";
import { FsError, openFuseFile } from "@poe-code/safe-fs/runtime-core";

const options = {skip:!WebAssembly.Suspending};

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
