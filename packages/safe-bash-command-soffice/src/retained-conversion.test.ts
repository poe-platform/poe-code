import assert from "node:assert/strict";
import { it } from "node:test";
import { compareIdentity } from "@poe-code/safe-fs/contracts";
import { MemoryFileSystem } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeFileCli } from "./index.js";

for (const [name, source, format] of [
  ["input.txt", "source text\n", "txt"],
  ["input.rtf", String.raw`{\rtf1 Title\par second & <third>}`, "txt"],
  ["input.rtf", String.raw`{\rtf1 Title\par second & <third>}`, "html"]
]) it(`retains ${name} to ${format} through the file SDK`,async()=>{
  const fs=new MemoryFileSystem();await fs.mkdir("/out");const bytes=new TextEncoder().encode(source!);
  await fs.writeFile("/"+name,bytes);
  const args=["--convert-to",format!,"--outdir","/out","/"+name];
  const files=new Map([["/"+name,bytes]]),expected=await runSofficeCli(args,files);
  const filesystem=fs;
  let stdout="",stderr="";
  const actual=await runSofficeFileCli(args,{filesystem:filesystem.fuse!,stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
  assert.deepEqual({...actual,stdout,stderr},expected);
  assert.deepEqual(await fs.readFile("/out/input."+format),files.get("/out/input."+format));
  assert.deepEqual((await fs.readdir("/out")).map(entry=>entry.name),["input."+format]);
});

for (const format of ["txt", "html"]) it(`keeps large RTF output contiguous while metadata caches spill (${format})`,async()=>{
  const fs=new MemoryFileSystem();await fs.mkdir("/out");
  const bytes=new TextEncoder().encode("{\\rtf1 "+"a & ".repeat(300000)+"\\par "+"next\\par ".repeat(5000)+"}");
  await fs.writeFile("/input.rtf",bytes);
  const args=["--convert-to",format,"--outdir","/out","/input.rtf"],files=new Map([["/input.rtf",bytes]]);
  const expected=await runSofficeCli(args,files);
  const filesystem=fs;
  const actual=await runSofficeFileCli(args,{filesystem:filesystem.fuse!,stdout:{async write(){}},stderr:{async write(bytes){assert.fail(new TextDecoder().decode(bytes));}}});
  assert.equal(actual.exitCode,expected.exitCode);assert.deepEqual(await fs.readFile("/out/input."+format),files.get("/out/input."+format));
  assert.deepEqual((await fs.readdir("/")).map(entry=>entry.name).sort(),["input.rtf","out"]);
});

for (const kind of ["file","symlink","hardlink"] as const) it(`preserves output identity and mode through ${kind}`,async()=>{
  const fs=new MemoryFileSystem();await fs.writeFile("/input.rtf",new TextEncoder().encode("{\\rtf1 visible}"));
  await fs.mkdir("/out");await fs.writeFile("/out/input.txt",new TextEncoder().encode("saved"));await fs.chmod("/out/input.txt",0o640);
  if(kind==="hardlink")await fs.link("/out/input.txt","/alias");
  if(kind==="symlink"){await fs.rename("/out/input.txt","/target");await fs.symlink("/target","/out/input.txt");}
  const before=await fs.stat("/out/input.txt");
  const result=await runSofficeFileCli(["--convert-to","txt","--outdir","/out","/input.rtf"],{filesystem:fs.fuse!,stdout:{async write(){}},stderr:{async write(){assert.fail("unexpected diagnostic");}}});
  const after=await fs.stat("/out/input.txt");
  assert.equal(result.exitCode,0);assert.equal(after.mode,before.mode);assert.equal(compareIdentity(before,after),"same");
  assert.equal(new TextDecoder().decode(await fs.readFile(kind==="hardlink"?"/alias":kind==="symlink"?"/target":"/out/input.txt")),"visible\n");
  if(kind==="symlink")assert.equal((await fs.lstat("/out/input.txt")).type,"symlink");
});

for(const mode of ["write","finish","publish","cancel","budget"] as const)it(`preserves existing output and retires staging on ${mode}`,async()=>{
  const fs=new MemoryFileSystem(),controller=new AbortController(),failure=new Error(mode),saved=new TextEncoder().encode("saved");
  await fs.writeFile("/input.rtf",new TextEncoder().encode("{\\rtf1 "+"a".repeat(1100000)+"}"));await fs.writeFile("/input.txt",saved);
  const scratch=new Set<unknown>();let created=0,closed=0;
  const filesystem=new Proxy(fs.fuse!, {get(target,key){if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const entry=await target.createAnonymous!(...args);created++;scratch.add(entry.fh);return entry;};
 if(key==="release")return async(...args:Parameters<typeof target.release>)=>{if(scratch.delete(args[1]))closed++;return target.release(...args);};
if(key==="publish")return async(parent:Parameters<NonNullable<typeof target.publish>>[0],name:Uint8Array,chunks:AsyncIterable<Uint8Array>,options:Parameters<NonNullable<typeof target.publish>>[3])=>{
if(mode==="publish")throw failure;
const source=(async function*(){for await(const bytes of chunks){if(mode==="write")throw failure;if(mode==="cancel")controller.abort(failure);yield bytes;}if(mode==="finish")throw failure;})();
return target.publish!(parent,name,source,options);
};
const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  const execution=runSofficeFileCli(["--convert-to","txt","/input.rtf"],{filesystem:filesystem,signal:controller.signal,limits:mode==="budget"?{maxOutputBytes:100}:{},stdout:{async write(){}},stderr:{async write(){assert.fail("unexpected diagnostic");}}});
  await assert.rejects(execution,error=>mode==="budget"?error instanceof RangeError:error===failure);
  assert.deepEqual(await fs.readFile("/input.txt"),saved);assert.equal(closed,created);
  assert.deepEqual((await fs.readdir("/")).map(entry=>entry.name).sort(),["input.rtf","input.txt"]);
});

it("replays earlier conversion results when they are later input operands",async()=>{
  const fs=new MemoryFileSystem(),bytes=new TextEncoder().encode("{\\rtf1   first \\par second }");
  await fs.mkdir("/out");await fs.writeFile("/input.rtf",bytes);
  const args=["--convert-to","txt","--outdir","/out","/input.rtf","/out/input.txt"];
  const files=new Map([["/input.rtf",bytes]]),expected=await runSofficeCli(args,files);let stdout="",stderr="";
  const actual=await runSofficeFileCli(args,{filesystem:fs.fuse!,stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
  assert.deepEqual({...actual,stdout,stderr},expected);assert.deepEqual(await fs.readFile("/out/input.txt"),files.get("/out/input.txt"));
});

for(const race of ["ancestor","destination"] as const)it(`refuses a changed ${race} before publication`,async()=>{
  const fs=new MemoryFileSystem(),encode=(value:string)=>new TextEncoder().encode(value);
  await fs.mkdir("/out");await fs.writeFile("/input.rtf",encode("{\\rtf1 replacement}"));await fs.writeFile("/out/input.txt",encode("saved"));
  const filesystem=new Proxy(fs.fuse!, {get(target,key){if(key==="publish")return async(...args:Parameters<NonNullable<typeof target.publish>>)=>{if(race==="ancestor"){await fs.rename("/out","/saved");await fs.mkdir("/out");}await fs.writeFile("/out/input.txt",encode("concurrent output"));return target.publish!(...args);};
const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  await assert.rejects(runSofficeFileCli(["--convert-to","txt","--outdir","/out","/input.rtf"],{filesystem:filesystem,stdout:{async write(){}},stderr:{async write(){assert.fail("unexpected diagnostic");}}}),error=>error instanceof Error&&"code" in error&&error.code==="EAGAIN");
  assert.equal(new TextDecoder().decode(await fs.readFile("/out/input.txt")),"concurrent output");
  if(race==="ancestor")assert.equal(new TextDecoder().decode(await fs.readFile("/saved/input.txt")),"saved");
  assert.deepEqual((await fs.readdir(race==="ancestor"?"/saved":"/out")).map(entry=>entry.name),["input.txt"]);
});
