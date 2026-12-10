import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = [["-bx", "a\nb\u001b\u0007c\n", "ac\nb\n"], ["-bfx", "a\u001b\bb\n", " b\u001b9\ra\n"], ["-bfx", "a\u001b\tb\n", "a\u001b9\r b\n\u001b9"]];
for(const runtime of ["TypeScript","Rust"]) test(`${runtime} col native escape-control motions`,async()=>{
 let shell;
 if(runtime==="Rust") shell=new RustWasmBash({cwd:"/",forceNative:true});
 else {const { Shell, agentCommands }=await import("@poe-platform/safe-bash");shell=new Shell({fs:createMemoryFuseFileSystem()}).use(agentCommands());}
 try {
  for(const [flags,input,expected] of cases) {
   const result=await shell.exec(`col ${flags}`,{stdin:input});
   assert.deepEqual([result.exitCode,result.stdout,result.stderr],[0,expected,""]);
  }
  if(runtime==="Rust") assert.equal(shell._companion,null);
 }finally{await shell.dispose();}
});
