import assert from "node:assert/strict";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand, type AwkCommandsOptions } from "./index.js";

// Expected outputs follow the GNU awk manual's arrays-of-arrays, switch,
// indirect-function-call, typeof, isarray and patsplit contracts.
const cases = [
  ['nested arrays and comma keys', 'BEGIN { a[1][2]=7; a[1][2]++; a[1,2]=9; print a[1][2], a[1,2], length(a), isarray(a[1]); for (i in a[1]) print i; print (2 in a[1]); delete a[1][2]; print length(a[1]); delete a[1]; print length(a) }', '8 9 2 1\n2\n1\n0\n1\n'],
  ['nested array parameters', 'function fill(x) { x[2][3]=4 } function read(x) { return x[3] } BEGIN { fill(a[1]); print read(a[1][2]); delete a; print length(a) }', '4\n0\n'],
  ['value types', 'BEGIN { a[1][2]=3; print typeof(a), typeof(a[1]), typeof(a[1][2]), typeof("3"), typeof(missing), isarray(missing); split("42", b); print typeof(b[1]) }', 'array array number string untyped 0\nstrnum\n'],
  // Compact GNU awk 5.2.1 results; no native reference commands run in tests.
  ['unset scalar comparison types', 'BEGIN { print typeof(x); z=(x==0); print typeof(x); print typeof(y); z=(y==""); print typeof(y) }', 'untyped\nunassigned\nuntyped\nunassigned\n'],
  ['comparison operand evaluation and local scope', 'function rhs() { print typeof(x); return 0 } function lhs() { return 0 } function local(x) { print typeof(x); print (x==0),typeof(x) } BEGIN { print (x==rhs()),typeof(x); print (lhs()==y),typeof(y); local(); print typeof(y); print (0 && never==0),typeof(never) }', 'unassigned\n1 unassigned\n1 unassigned\nuntyped\n1 unassigned\nunassigned\n0 untyped\n'],
  ['comparison preserves assigned and array element types', 'BEGIN { n=7; s="7"; split("7",a); print (n==7),(s=="7"),(a[1]==7); print typeof(n),typeof(s),typeof(a[1]); print (missing[1]==0),typeof(missing[1]) }', '1 1 1\nnumber string strnum\n1 untyped\n'],
  ['switch fallthrough and regex', 'BEGIN { switch (2) { case 1: print "wrong"; break; case 2: print "two"; default: print "tail" }; switch ("abc") { case /^a/: print "match"; break; default: print "wrong" } }', 'two\ntail\nmatch\n'],
  ['indirect functions', 'function twice(x) { return x*2 } BEGIN { f="twice"; print @f(6) }', '12\n'],
  ['patsplit fields and separators', 'BEGIN { print patsplit("--ab12cd!", a, /[a-z]+/, s); print a[1], a[2]; print s[0], s[1], s[2]; print patsplit("123", a, /[a-z]+/, s), length(a), s[0] }', '2\nab cd\n-- 12 !\n0 0 123\n'],
  ['switch default and loop continue', 'BEGIN { for (i=0;i<3;i++) { switch(i) { case 1: continue; default: print i } }; switch("z") { case /^a/: print "wrong"; break; default: print "default" } }', '0\n2\ndefault\n'],
  ['array sorting preserves subarrays', 'BEGIN { a["x"][1]=9; a["y"]=2; print asort(a,b), b[1], b[2][1]; delete a; print b[2][1]; print asort(b), b[2][1] }', '2 2 9\n9\n2 9\n'],
  ['patsplit empty matches', 'BEGIN { print patsplit("ab", a, /x*/); print length(a), length(a[1]), length(a[3]) }', '3\n3 0 0\n'],
  ['patsplit empty-match separators', 'BEGIN { n=patsplit("ab",a,/x*/,s); print n,length(a),length(s); print "[" s[0] "][" s[1] "][" s[2] "][" s[3] "]" }', '3 3 4\n[][a][b][]\n'],
  ['load directive', '@load "ordchr"\nBEGIN { print chr(65), ord("B") }', 'A 66\n'],
  ['namespaces', '@namespace "demo"\nfunction twice(x) { return x*2 } BEGIN { a=3; print twice(a), awk::a }', '6 \n'],
  ['include directive', '@include "/library.awk"\n@include "/library.awk"\nBEGIN { print twice(4) }', '8\n'],
  ['existing scalar arrays and split', 'BEGIN { a[1]=2; a[1]+=3; print a[1], split("a b", b), b[2] }', '5 2 b\n'],
];
async function run(program: string, options: AwkCommandsOptions = {}) {
  const argumentValues = createCommandArguments([program!]);
  let stdout = "", stderr = "";
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/library.awk", new TextEncoder().encode("function twice(x) { return x*2 }"));
  const result = await createAwkCommand(options).execute({ command: "awk", args: argumentValues.args, argumentValues,
    cwd: "/", env: {}, fs, stdin: toByteSource(new Uint8Array()),
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } }, signal: new AbortController().signal });
  return { stdout, stderr, exitCode: result.exitCode };
}
for (const [name, program, expected] of cases) test(`GNU awk: ${name}`, async () => {
  assert.deepEqual(await run(program!), { stdout: expected, stderr: "", exitCode: 0 });
});

// Recorded with GNU awk 5.2.1, LC_ALL=C. Check membership before reading s[0].
for (const pattern of ['/[a-z]+/', '"[a-z]+"', 'FPAT', '/x*/', '""']) {
  for (const reused of [false, true]) test(`patsplit empty input clears ${reused ? "reused" : "fresh"} arrays with ${pattern}`, async () => {
    const program = `BEGIN {
      FPAT="[a-z]+"
      ${reused ? 'patsplit("--ab12cd!",a,/[a-z]+/,s)' : ""}
      n=patsplit("",a,${pattern},s)
      print n,length(a),length(s),(0 in s)
    }`;
    assert.deepEqual(await run(program), { stdout: "0 0 0 0\n", stderr: "", exitCode: 0 });
  });
}

test("patsplit empty input returns the array entry quota", async () => {
  const program = 'BEGIN { patsplit("a b",a,/[a-z]+/,s); patsplit("",a,/[a-z]+/,s); for(i=0;i<5;i++) b[i]=i; print length(a),length(s),length(b) }';
  assert.deepEqual(await run(program, { maxArrayEntries: 6 }),
    { stdout: "0 0 5\n", stderr: "", exitCode: 0 });
});

for (const [program, message, options] of [
  ['BEGIN { a[1]=2; a[1][2]=3 }', 'scalar used as an array', {}],
  ['BEGIN { a[1][2]=3; a[1]=2 }', 'cannot assign a scalar', {}],
  ['BEGIN { a[1][2]=3; print a[1] }', 'array used in scalar context', {}],
  ['BEGIN { a[1][2]=3 }', 'array entry limit', { maxArrayEntries: 2 }],
  ['BEGIN { patsplit("a b", a, /[a-z]+/, s) }', 'array entry limit', { maxArrayEntries: 3 }],
  ['BEGIN { f="missing"; @f() }', 'invalid indirect function', {}],
  ['function f(x) { return x } BEGIN { name="f"; @name(1,2) }', 'invalid argument count', {}],
  ['@load "/host/native.so"\nBEGIN { print "wrong" }', 'unsupported awk extension', {}],
  ['@include "/missing.awk"\nBEGIN { print "wrong" }', 'ENOENT', {}],
] as const) test(`GNU awk failure: ${program}`, async () => {
  const result = await run(program, options);
  assert.equal(result.exitCode, message === "ENOENT" ? 1 : 2);
  assert.equal(result.stdout, "");
  assert.ok(result.stderr.includes(message), result.stderr);
});

test("deleting subarrays returns their entry quota", async () => {
  assert.deepEqual(await run('BEGIN { for(i=0;i<20;i++) { a[1][2]=i; delete a[1] }; print length(a) }', { maxArrayEntries: 3 }),
    { stdout: "0\n", stderr: "", exitCode: 0 });
});
