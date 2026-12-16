import assert from "node:assert/strict";
import { it } from "node:test";
import { createMemoryFuseFileSystem, mkdirFusePath, writeFuseFile, readFuseFile, readFuseDirectory, setattrFusePath, linkFusePath, renameFusePath, resolveFusePath, symlinkFusePath, statFusePath } from "@poe-code/safe-fs/core";
import { runSofficeCli, runSofficeCliSync, runSofficeFileCli, readZipArchiveEntries } from "./index.js";

for (const [format, inputs] of [
  ["docx", ["/input.txt", "/out/input.docx"]],
  ["html", ["/input.md", "/input.rtf", "/input.txt"]]
] as const) it(`preserves escaped text and chained or mixed operands (${format})`, async () => {
  const sources = new Map(Object.entries({
    "/input.txt": 'plain & <angle> "quote"\n',
    "/input.md": '# Heading & <angle> "quote"\n\nbody\n',
    "/input.rtf": String.raw`{\rtf1 rich & <angle> "quote"}`
  }).map(([name, text]) => [name, new TextEncoder().encode(text)]));
  const args = ["--convert-to", format, "--outdir", "/out", ...inputs];
  const files = new Map(sources), expected = runSofficeCliSync(args, files);
  assert.equal(expected.exitCode, 0);
  const asyncFiles = new Map(sources);
  assert.deepEqual(await runSofficeCli(args, asyncFiles), expected);
  assert.deepEqual([...asyncFiles.keys()], [...files.keys()]);
  for (const [path, bytes] of asyncFiles) {
    if (path.endsWith(".docx")) assert.deepEqual(readZipArchiveEntries(bytes), readZipArchiveEntries(files.get(path)!));
    else assert.deepEqual(bytes, files.get(path));
  }
  const fs = createMemoryFuseFileSystem();
  for (const [path, bytes] of sources) await writeFuseFile(fs, path, bytes);
  let stdout = "", stderr = "";
  const actual = await runSofficeFileCli(args, { filesystem: fs,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }
  });
  assert.deepEqual({ ...actual, stdout, stderr }, expected);
  for (const [path, bytes] of asyncFiles) {
    const output = await readFuseFile(fs, path);
    if (path.endsWith(".docx")) assert.deepEqual(readZipArchiveEntries(output), readZipArchiveEntries(bytes));
    else assert.deepEqual(output, bytes);
  }
});

for (const [name, source, format] of [
  ["input.txt", "source text\n", "txt"],
  ["input.rtf", String.raw`{\rtf1 Title\par second & <third>}`, "txt"],
  ["input.rtf", String.raw`{\rtf1 Title\par second & <third>}`, "html"]
]) it(`retains ${name} to ${format} through the file SDK`,async()=>{
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/out");const bytes=new TextEncoder().encode(source!);
  await writeFuseFile(fs, "/"+name,bytes);
  const args=["--convert-to",format!,"--outdir","/out","/"+name];
  const files=new Map([["/"+name,bytes]]),expected=await runSofficeCli(args,files);
  const filesystem=fs;
  let stdout="",stderr="";
  const actual=await runSofficeFileCli(args,{filesystem:filesystem,stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
  assert.deepEqual({...actual,stdout,stderr},expected);
  assert.deepEqual(await readFuseFile(fs, "/out/input."+format),files.get("/out/input."+format));
  assert.deepEqual((await readFuseDirectory(fs, "/out")).map(entry=>new TextDecoder().decode(entry.name)),["input."+format]);
});

for (const format of ["txt", "html"]) it(`keeps large RTF output contiguous while metadata caches spill (${format})`,async()=>{
  const fs=createMemoryFuseFileSystem();await mkdirFusePath(fs, "/out");
  const bytes=new TextEncoder().encode("{\\rtf1 "+"a & ".repeat(300000)+"\\par "+"next\\par ".repeat(5000)+"}");
  await writeFuseFile(fs, "/input.rtf",bytes);
  const args=["--convert-to",format,"--outdir","/out","/input.rtf"],files=new Map([["/input.rtf",bytes]]);
  const expected=await runSofficeCli(args,files);
  const filesystem=fs;
  const actual=await runSofficeFileCli(args,{filesystem:filesystem,stdout:{async write(){}},stderr:{async write(bytes){assert.fail(new TextDecoder().decode(bytes));}}});
  assert.equal(actual.exitCode,expected.exitCode);assert.deepEqual(await readFuseFile(fs, "/out/input."+format),files.get("/out/input."+format));
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort(),["input.rtf","out"]);
});

for (const kind of ["file","symlink","hardlink"] as const) it(`preserves output identity and mode through ${kind}`,async()=>{
  const fs=createMemoryFuseFileSystem();await writeFuseFile(fs, "/input.rtf",new TextEncoder().encode("{\\rtf1 visible}"));
  await mkdirFusePath(fs, "/out");await writeFuseFile(fs, "/out/input.txt",new TextEncoder().encode("saved"));await setattrFusePath(fs, "/out/input.txt",{ mode: 0o640 });
  if(kind==="hardlink")await linkFusePath(fs, "/out/input.txt","/alias");
  if(kind==="symlink"){await renameFusePath(fs, "/out/input.txt","/target");await symlinkFusePath(fs, "/target","/out/input.txt");}
  const before = await resolveFusePath(fs, "/out/input.txt");
  try {
    const result=await runSofficeFileCli(["--convert-to","txt","--outdir","/out","/input.rtf"],{filesystem:fs,stdout:{async write(){}},stderr:{async write(){assert.fail("unexpected diagnostic");}}});
    assert.equal(result.exitCode, 0);
    const after = await resolveFusePath(fs, "/out/input.txt");
    try {
      assert.equal(after.attr.mode, before.attr.mode);
      assert.equal(await fs.sameInode!(before.ino, after.ino), true);
    } finally {
      await after.forget();
    }
  } finally {
    await before.forget();
  }
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, kind==="hardlink"?"/alias":kind==="symlink"?"/target":"/out/input.txt")),"visible\n");
  if(kind==="symlink")assert.equal((await statFusePath(fs, "/out/input.txt", { followFinal: false })).type,"symlink");
});

for(const mode of ["write","finish","publish","cancel","budget"] as const)it(`preserves existing output and retires staging on ${mode}`,async()=>{
  const fs=createMemoryFuseFileSystem(),controller=new AbortController(),failure=new Error(mode),saved=new TextEncoder().encode("saved");
  await writeFuseFile(fs, "/input.rtf",new TextEncoder().encode("{\\rtf1 "+"a".repeat(1100000)+"}"));await writeFuseFile(fs, "/input.txt",saved);
  const scratch=new Set<unknown>();let created=0,closed=0;
  const filesystem=new Proxy(fs, {get(target,key){if(key==="createAnonymous")return async(...args:Parameters<NonNullable<typeof target.createAnonymous>>)=>{const entry=await target.createAnonymous!(...args);created++;scratch.add(entry.fh);return entry;};
 if(key==="release")return async(...args:Parameters<typeof target.release>)=>{if(scratch.delete(args[1]))closed++;return target.release(...args);};
if(key==="publish")return async(parent:Parameters<NonNullable<typeof target.publish>>[0],name:Uint8Array,chunks:AsyncIterable<Uint8Array>,options:Parameters<NonNullable<typeof target.publish>>[3])=>{
if(mode==="publish")throw failure;
const source=(async function*(){for await(const bytes of chunks){if(mode==="write")throw failure;if(mode==="cancel")controller.abort(failure);yield bytes;}if(mode==="finish")throw failure;})();
return target.publish!(parent,name,source,options);
};
const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  const execution=runSofficeFileCli(["--convert-to","txt","/input.rtf"],{filesystem:filesystem,signal:controller.signal,limits:mode==="budget"?{maxOutputBytes:100}:{},stdout:{async write(){}},stderr:{async write(){assert.fail("unexpected diagnostic");}}});
  await assert.rejects(execution,error=>mode==="budget"?error instanceof RangeError:error===failure);
  assert.deepEqual(await readFuseFile(fs, "/input.txt"),saved);assert.equal(closed,created);
  assert.deepEqual((await readFuseDirectory(fs, "/")).map(entry=>new TextDecoder().decode(entry.name)).sort(),["input.rtf","input.txt"]);
});

it("replays earlier conversion results when they are later input operands",async()=>{
  const fs=createMemoryFuseFileSystem(),bytes=new TextEncoder().encode("{\\rtf1   first \\par second }");
  await mkdirFusePath(fs, "/out");await writeFuseFile(fs, "/input.rtf",bytes);
  const args=["--convert-to","txt","--outdir","/out","/input.rtf","/out/input.txt"];
  const files=new Map([["/input.rtf",bytes]]),expected=await runSofficeCli(args,files);let stdout="",stderr="";
  const actual=await runSofficeFileCli(args,{filesystem:fs,stdout:{async write(bytes){stdout+=new TextDecoder().decode(bytes);}},stderr:{async write(bytes){stderr+=new TextDecoder().decode(bytes);}}});
  assert.deepEqual({...actual,stdout,stderr},expected);assert.deepEqual(await readFuseFile(fs, "/out/input.txt"),files.get("/out/input.txt"));
});

for(const race of ["ancestor","destination"] as const)it(`refuses a changed ${race} before publication`,async()=>{
  const fs=createMemoryFuseFileSystem(),encode=(value:string)=>new TextEncoder().encode(value);
  await mkdirFusePath(fs, "/out");await writeFuseFile(fs, "/input.rtf",encode("{\\rtf1 replacement}"));await writeFuseFile(fs, "/out/input.txt",encode("saved"));
  const filesystem=new Proxy(fs, {get(target,key){if(key==="publish")return async(...args:Parameters<NonNullable<typeof target.publish>>)=>{if(race==="ancestor"){await renameFusePath(fs, "/out","/saved");await mkdirFusePath(fs, "/out");}await writeFuseFile(fs, "/out/input.txt",encode("concurrent output"));return target.publish!(...args);};
const value=Reflect.get(target,key,target);return typeof value==="function"?value.bind(target):value;}});
  await assert.rejects(runSofficeFileCli(["--convert-to","txt","--outdir","/out","/input.rtf"],{filesystem:filesystem,stdout:{async write(){}},stderr:{async write(){assert.fail("unexpected diagnostic");}}}),error=>error instanceof Error&&"code" in error&&error.code==="EAGAIN");
  assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/out/input.txt")),"concurrent output");
  if(race==="ancestor")assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/saved/input.txt")),"saved");
  assert.deepEqual((await readFuseDirectory(fs, race==="ancestor"?"/saved":"/out")).map(entry=>new TextDecoder().decode(entry.name)),["input.txt"]);
});
