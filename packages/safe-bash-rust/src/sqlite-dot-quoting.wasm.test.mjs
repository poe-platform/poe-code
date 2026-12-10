import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import assert from "node:assert/strict";
import test from "node:test";
import {RustWasmBash} from "./index.js";
const cases = [
  [".print hello;\u000b", [104, 101, 108, 108, 111, 10]],
  [".print a b ", [97, 194, 160, 98, 194, 160, 10]],
  [".print  ", [194, 160, 10]],
  [".print x ;", [120, 194, 160, 10]],
  [".print x　  ", [120, 227, 128, 128, 10]],
  [".print \"hello world\" 'second value' bare", [104, 101, 108, 108, 111, 32, 119, 111, 114, 108, 100, 32, 115, 101, 99, 111, 110, 100, 32, 118, 97, 108, 117, 101, 32, 98, 97, 114, 101, 10]],
  [".print '\\n' '\\t' '\\r' '\\x41' '\\101'", [92, 110, 32, 92, 116, 32, 92, 114, 32, 92, 120, 52, 49, 32, 92, 49, 48, 49, 10]],
  [".print \"\\n\" \"\\t\" \"\\r\" \"\\a\" \"\\b\" \"\\v\" \"\\f\"", [10, 32, 9, 32, 13, 32, 7, 32, 8, 32, 11, 32, 12, 10]],
  [".print \"\\x41\" \"\\101\" \"\\x4\" \"\\1\" \"\\777\"", [65, 32, 65, 32, 4, 32, 1, 32, 255, 10]],
  [".print \"a\\\"b\" \"a\\\\b\" \"a\\zb\"", [97, 34, 98, 32, 97, 92, 98, 32, 97, 122, 98, 10]],
  [".print 'a\\'b'", [97, 92, 32, 98, 39, 10]],
  [".print \"a\"b", [97, 32, 98, 10]],
  [".print \"unterminated", [117, 110, 116, 101, 114, 109, 105, 110, 97, 116, 101, 100, 10]],
  [".print \"\" ''", [32, 10]],
  [".print café 世界", [99, 97, 102, 195, 169, 32, 228, 184, 150, 231, 149, 140, 10]],
  [".print \"\\xC3\\xA9\" \"\\x00tail\" after", [195, 169, 32, 32, 97, 102, 116, 101, 114, 10]],
  [".print \\n \\t", [92, 110, 32, 92, 116, 10]],
  [".print hello;", [104, 101, 108, 108, 111, 10]],
  [".print hello;;", [104, 101, 108, 108, 111, 59, 10]],
  [".print x;y", [120, 59, 121, 10]],
  [".print;", [10]],
  [".print -- comment /* literal */ ;", [45, 45, 32, 99, 111, 109, 109, 101, 110, 116, 32, 47, 42, 32, 108, 105, 116, 101, 114, 97, 108, 32, 42, 47, 10]]
];
for (const runtime of ["TypeScript","Rust"]) test(`${runtime} sqlite dot quoting and escaped bytes`,async()=>{
 let shell;
 if(runtime==="Rust") shell=new RustWasmBash({cwd:"/",forceNative:true});
 else {const { Shell, agentCommands }=await import("@poe-platform/safe-bash");shell=new Shell({fs:createMemoryFuseFileSystem()}).use(agentCommands());}
 try {
  let next = 0;
  for(const [line,expected] of cases) for(const output of ["", ".once /result\n", ".output /result\n"]) {
   const path = `/result${next++}`;
   const result=await shell.exec("sqlite3 :memory:",{stdin:output.replace("/result",path)+line+"\n"});
   assert.equal(result.exitCode,0,result.stderr);assert.equal(result.stderr,"");
   assert.deepEqual(Buffer.from(result.stdoutBytes),Buffer.from(output?[]:expected),line);
   if(output) assert.deepEqual(Buffer.from((await shell.exec(`cat ${path}`)).stdoutBytes),Buffer.from(expected),line);
  }
  const script = String.raw`.print "a\"b"` + "\nSELECT 1;\n.print -- comment /* literal */ ;\nSELECT 2;\n.mode csv;\n.headers on;\nSELECT 3 AS a;\n";
  const result = await shell.exec("sqlite3 :memory:",{stdin:script});
  assert.deepEqual([result.exitCode,result.stdout,result.stderr],[0,'a"b\n1\n-- comment /* literal */\n2\na\r\n3\r\n',""]);
  if(runtime==="Rust") assert.equal(shell._companion,null);
 }finally{await shell.dispose();}
});
