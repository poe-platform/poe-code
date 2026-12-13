import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = [["-bx", "a\nb\u001b\u0007c\n", "ac\nb\n"], ["-bfx", "a\u001b\bb\n", " b\u001b9\ra\n"], ["-bfx", "a\u001b\tb\n", "a\u001b9\r b\n\u001b9"]];
test(`Rust col native escape-control motions`,async()=>{
 const shell=new RustWasmBash({cwd:"/",forceNative:true});
 try {
  for(const [flags,input,expected] of cases) {
   const result=await shell.exec(`col ${flags}`,{stdin:input});
   assert.deepEqual([result.exitCode,result.stdout,result.stderr],[0,expected,""]);
  }
  assert.equal(shell._companion,null);
 }finally{await shell.dispose();}
});
