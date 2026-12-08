import assert from "node:assert/strict";
import test from "node:test";
import { MemoryFileSystem } from "../../src/fs/memory/index.js";
import { Shell } from "../../src/shell/shell.js";
import { createLsCommands } from "safe-bash-command-ls";
import { createFindDefinitions } from "safe-bash-command-find/find";
import type { CommandDefinition } from "safe-bash-contracts";
test("Shell accepts the shared inode filesystem without a legacy path adapter", async () => {
  const backing = new MemoryFileSystem();
  await backing.mkdir("/work");
  const shell = new Shell({ fs: backing.fuse!, cwd: "/work" });
  try {
    const result = await shell.exec(": > note");
    assert.equal(result.exitCode, 0, result.stderr);
    assert.deepEqual(await backing.readFile("/work/note"), new Uint8Array());
  } finally { await shell.dispose(); }
});
async function run(command: string, args: string[], options: { fs: MemoryFileSystem; commands: readonly CommandDefinition[] }) {
  const stdout: Uint8Array[] = [], stderr: Uint8Array[] = [];
  const definition = options.commands.find(entry => entry.name === command)!;
  const result = await definition.execute({ command, args, fs: options.fs.fuse!, cwd: "/work", env: {},
    signal: new AbortController().signal, stdin: (async function* () {})(),
    stdout: { async write(bytes) { stdout.push(bytes.slice()); } },
    stderr: { async write(bytes) { stderr.push(bytes.slice()); } },
  });
  return { ...result, stdout: Buffer.concat(stdout).toString(), stderr: Buffer.concat(stderr).toString() };
}
async function fixture() {
  const fs = new MemoryFileSystem();
  await fs.mkdir("/work/dir", {recursive:true});
  await fs.mkdir("/work/empty");
  await fs.writeFile("/work/dir/b",new Uint8Array());
  await fs.writeFile("/work/dir/a",new Uint8Array());
  Object.defineProperty(fs, "fuse", { value: fs.fuse, configurable: true });
  Object.defineProperty(fs,"readdir",{value:()=>{throw new Error("legacy readdir disabled");}});
  return fs;
}
test("ls uses native directory admission",async()=>{
 const result=await run("ls",["-1","dir"],{fs:await fixture(),commands:createLsCommands()});
 assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,"a\nb\n");
});
test("find and empty predicates use native directory admission",async()=>{
 const commands=createFindDefinitions(async()=>({exitCode:0}));
 const result=await run("find",[".","-type","d","-empty","-print"],{fs:await fixture(),commands});
 assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,"./empty\n");
});
for(const script of ["echo dir/*","shopt -s globstar; echo **/*"]){
 test(`native Shell glob enumeration: ${script}`,async()=>{
  const shell=new Shell({fs:(await fixture()).fuse!,cwd:"/work",deviceView:"provided"});
  shell.commands.register({name:"echo",async execute(context){await context.stdout.write(new TextEncoder().encode(context.args.join(" ")+"\n"));return {exitCode:0};}});
  try{const result=await shell.exec(script);assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,script.includes("globstar")?"dir dir/a dir/b empty\n":"dir/a dir/b\n");}
  finally{await shell.dispose();}
 });
}
for (const flags of [["-1"],["-1F"],["-1","--file-type"]]) test(`ls preserves special directory entries ${flags.join(" ")}`,async()=>{
 const fs=await fixture(),core=fs.fuse!;
 Object.defineProperty(fs,"fuse",{value:{...core,async readdir(){return {entries:[
  {name:new TextEncoder().encode("pipe"),type:"fifo",nextOffset:1n},
  {name:new TextEncoder().encode("socket"),type:"socket",nextOffset:2n},
 ],eof:true};}}});
 const result=await run("ls",[...flags,"dir"],{fs,commands:createLsCommands()});
 assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stdout,flags.length>1||flags[0]==="-1F"?"pipe|\nsocket=\n":"pipe\nsocket\n");
});
for (const args of [["dir"],["dir","-name","*"]]) test(`find native directory authority denies enumeration: ${args.join(" ")}`,async()=>{
 const {FsError}=await import("safe-bash-contracts");
 const fs=await fixture(),core=fs.fuse!;
 let denied=0,stdout="",stderr="";
 Object.defineProperty(fs,"fuse",{value:{...core,async readdir(){denied++;throw new FsError("EACCES");}}});
 const context={command:"find",args,fs:fs.fuse!,cwd:"/work",env:{},signal:new AbortController().signal,stdin:(async function*(){})(),
  stdout:{async write(bytes:Uint8Array){stdout+=new TextDecoder().decode(bytes);}},
  stderr:{async write(bytes:Uint8Array){stderr+=new TextDecoder().decode(bytes);}},
 };
 const result=await createFindDefinitions(async()=>({exitCode:0}))[0]!.execute(context);
 assert.equal(result.exitCode,1,stderr);assert.ok(denied>0);assert.ok(!stdout.includes("dir/a"));
});
