import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";

import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { createLsCommands } from "safe-bash-command-ls";
import { createFindDefinitions } from "safe-bash-command-find/find";
import type { CommandDefinition } from "safe-bash-contracts";
test("Shell accepts the shared inode filesystem without a legacy path adapter", async () => {
  const backing = createMemoryFuseFileSystem();
  await mkdirFusePath(backing, "/work");
  const shell = new Shell({ fs: backing, cwd: "/work" });
  try {
    const result = await shell.exec(": > note");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await readFuseFile(backing, "/work/note"), new Uint8Array());
  } finally { await shell.dispose(); }
});
async function run(command: string, args: string[], options: { fs: ReturnType<typeof createMemoryFuseFileSystem>; commands: readonly CommandDefinition[] }) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const definition = options.commands.find(entry => entry.name === command)!;
  const result = await definition.execute({ command, args, fs: options.fs, cwd: "/work", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}
async function fixture() {
  const fs = createMemoryFuseFileSystem();
  await mkdirFusePath(fs, "/work/dir", {recursive:true});
  await mkdirFusePath(fs, "/work/empty");
  await writeFuseFile(fs, "/work/dir/b", new Uint8Array());
  await writeFuseFile(fs, "/work/dir/a", new Uint8Array());
  return fs;
}
test("ls uses native directory admission",async()=>{
 const result=await run("ls",["-1","dir"],{fs:await fixture(),commands:createLsCommands()});
 assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,"a\nb\n");
});
test("ls preserves provider enumeration order with -U", async () => {
 const fs = await fixture();
 delete fs.readdirChild;
 fs.readdir = async () => ({ entries: ["b", "a"].map((name, index) => ({
  name: new TextEncoder().encode(name), type: "file" as const, nextOffset: BigInt(index + 1),
 })), eof: true });
 const result = await run("ls", ["-U", "dir"], { fs, commands: createLsCommands() });
 assert.deepEqual(result, { exitCode: 0, stdout: "b\na\n", stderr: "" });
});
test("find and empty predicates use native directory admission",async()=>{
 const commands=createFindDefinitions(async()=>({exitCode:0}));
 const result=await run("find",[".","-type","d","-empty","-print"],{fs:await fixture(),commands});
 assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,"./empty\n");
});
for(const script of ["echo dir/*","shopt -s globstar; echo **/*"]){
 test(`native Shell glob enumeration: ${script}`,async()=>{
  const shell=new Shell({fs:(await fixture()),cwd:"/work",deviceView:"provided"});
  shell.commands.register({name:"echo",async execute(context){await context.stdout.write(new TextEncoder().encode(context.args.join(" ")+"\n"));return {exitCode:0};}});
  try{const result=await shell.exec(script);assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,script.includes("globstar")?"dir dir/a dir/b empty\n":"dir/a dir/b\n");}
  finally{await shell.dispose();}
 });
}
for (const flags of [["-1"],["-1F"],["-1","--file-type"]]) test(`ls preserves special directory entries ${flags.join(" ")}`,async()=>{
 const fs=await fixture(),core = { ...fs };
 Object.assign(fs, {...core,async readdir(){return {entries:[
  {name:new TextEncoder().encode("pipe"),type:"fifo",nextOffset:1n},
  {name:new TextEncoder().encode("socket"),type:"socket",nextOffset:2n},
 ],eof:true};}});
 const result=await run("ls",[...flags,"dir"],{fs,commands:createLsCommands()});
 assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,flags.length>1||flags[0]==="-1F"?"pipe|\nsocket=\n":"pipe\nsocket\n");
});
for (const args of [["dir"],["dir","-name","*"]]) test(`find native directory authority denies enumeration: ${args.join(" ")}`,async()=>{
 const {FsError}=await import("safe-bash-contracts");
 const fs=await fixture(),core = { ...fs };
 let denied=0,stdout="",stderr="";
 Object.assign(fs, {...core,async readdir(){denied++;throw new FsError("EACCES");}});
 const context={command:"find",args,fs:fs,cwd:"/work",env:{},signal:new AbortController().signal,stdin:(async function*(){})(),
  stdout:{async write(bytes:Uint8Array){stdout+=new TextDecoder().decode(bytes);}},
  stderr:{async write(bytes:Uint8Array){stderr+=new TextDecoder().decode(bytes);}},
 };
 const result=await createFindDefinitions(async()=>({exitCode:0}))[0]!.execute(context);
 assert.equal(result.exitCode,1,stderr);assert.ok(denied>0);assert.ok(!stdout.includes("dir/a"));
});
