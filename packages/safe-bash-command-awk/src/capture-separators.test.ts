import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand, type AwkLimits } from "./index.js";

async function run(source: string, limits: AwkLimits = {}) {
  const argumentValues = createCommandArguments([source]);
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    const result = await createAwkCommand(limits).execute({
      command: "awk", args: argumentValues.args, argumentValues, cwd: "/", env: {},
      fs, stdin: toByteSource(""), signal: new AbortController().signal,
      stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
      stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    });
    return { exitCode: result.exitCode, stdout, stderr };
  } finally {
    await fs.destroy();
  }
}

// GNU awk match() and split() contracts; separator boundaries recorded with GNU awk 5.2.1, LC_ALL=C.
for (const [name, source, stdout] of [
  ["capture positions distinguish repeated text", 'BEGIN { SUBSEP=":"; print match("xaa", /a(a)/, a), RSTART, RLENGTH; print a[0], a[0,"start"], a[0,"length"], a[1], a[1,"start"], a[1,"length"], length(a) }', "2 2 2\naa 2 2 a 3 1 6\n"],
  ["nested, repeated, empty and unmatched captures", 'BEGIN { match("zaaa", /((a)+)(b)?()/, a); for(i=0;i<=4;i++) { print i,(i in a),((i,"start") in a),((i,"length") in a); if(i in a) print "[" a[i] "]",a[i,"start"],a[i,"length"] } }', "0 1 1 1\n[aaa] 2 3\n1 1 1 1\n[aaa] 2 3\n2 1 1 1\n[a] 4 1\n3 0 0 0\n4 1 1 1\n[] 5 0\n"],
  ["literal and simple repeat fast paths", 'BEGIN { match("zaaa", /(a+)/, a); print a[1,"start"],a[1,"length"]; match("za", /a/, a); print a[0,"start"],a[0,"length"],length(a); print match("z", /a/, a),RSTART,RLENGTH,length(a) }', "2 3\n2 1 3\n0 0 -1 0\n"],
  ["leading, interior and trailing whitespace", String.raw`BEGIN { n=split(" \ta\t b\n ",a," ",s); print n,a[1],a[2],length(s); for(i=0;i<=n;i++) printf "%d:[%s]\n",i,s[i] }`, "2 a b 3\n0:[ \t]\n1:[\t ]\n2:[\n ]\n"],
  ["absent boundaries stay absent and old separators clear", 'BEGIN { split(" a b ",a," ",s); print split("a b",a," ",s),length(s),(0 in s),(2 in s),"["s[1]"]"; print split("   ",a," ",s),length(a),length(s),"["s[0]"]"; print split("",a," ",s),length(s); print split("x",a," ",s),length(s) }', "2 1 0 0 [ ]\n0 0 1 [   ]\n0 0\n1 0\n"],
  ["ordinary and regex separators retain their indexing", 'BEGIN { print split(",a,,b,",a,/,/,s),length(s),(0 in s); for(i=1;i<=4;i++) printf "[%s]",s[i]; print ""; print split("a,b",a,",",s),length(s),s[1]; print split("ab",a,"",s),length(s) }', "5 4 0\n[,][,][,][,]\n2 1 ,\n2 1\n"],
  ["empty delimiter preserves fields and interior separator membership", 'BEGIN { n=split("abc",a,"",s); print n,length(s),(0 in s),(1 in s),(2 in s),(3 in s); print a[1],a[2],a[3],"["s[1]"]","["s[2]"]"; print split("x",a,"",s),length(a),length(s),a[1]; print split("",a,"",s),length(a),length(s) }', "3 2 0 1 1 0\na b c [] []\n1 1 0 x\n0 0 0\n"],
] as const) test(`GNU awk array metadata: ${name}`, async () => {
  assert.deepEqual(await run(source), { exitCode: 0, stdout, stderr: "" });
});

// Recorded with GNU awk 5.2.1, LC_ALL=C. Include membership as well as offsets:
// an unchosen alternative must not acquire entries for its nested groups.
for (const [input, pattern, groups, stdout] of [
  ["aa", "(a|aa)(a?)", 2, "1 2 9\n0:1:1:1:[aa]:1:2\n1:1:1:1:[a]:1:1\n2:1:1:1:[a]:2:1\n"],
  ["aa", "(aa|a)(a?)", 2, "1 2 9\n0:1:1:1:[aa]:1:2\n1:1:1:1:[aa]:1:2\n2:1:1:1:[]:3:0\n"],
  ["ab", "(a|ab)(b?)", 2, "1 2 9\n0:1:1:1:[ab]:1:2\n1:1:1:1:[a]:1:1\n2:1:1:1:[b]:2:1\n"],
  ["ab", "(ab|a)(b?)", 2, "1 2 9\n0:1:1:1:[ab]:1:2\n1:1:1:1:[ab]:1:2\n2:1:1:1:[]:3:0\n"],
  ["zaa", "(a|aa)(a?)", 2, "2 2 9\n0:1:1:1:[aa]:2:2\n1:1:1:1:[a]:2:1\n2:1:1:1:[a]:3:1\n"],
  ["aa", "(a|aa)", 1, "1 2 6\n0:1:1:1:[aa]:1:2\n1:1:1:1:[aa]:1:2\n"],
  ["aaa", "(a|aa)(a)", 2, "1 3 9\n0:1:1:1:[aaa]:1:3\n1:1:1:1:[aa]:1:2\n2:1:1:1:[a]:3:1\n"],
  ["aa", "((a)|(aa))(a?)", 4, "1 2 12\n0:1:1:1:[aa]:1:2\n1:1:1:1:[a]:1:1\n2:1:1:1:[a]:1:1\n3:0:0:0\n4:1:1:1:[a]:2:1\n"],
  ["ab", "((a)|(ab))(b?)", 4, "1 2 12\n0:1:1:1:[ab]:1:2\n1:1:1:1:[a]:1:1\n2:1:1:1:[a]:1:1\n3:0:0:0\n4:1:1:1:[b]:2:1\n"],
  ["aa", "(a|aa)(a|)", 2, "1 2 9\n0:1:1:1:[aa]:1:2\n1:1:1:1:[a]:1:1\n2:1:1:1:[a]:2:1\n"],
  ["aaa", "(a|aa)(a*)", 2, "1 3 9\n0:1:1:1:[aaa]:1:3\n1:1:1:1:[a]:1:1\n2:1:1:1:[aa]:2:2\n"],
  ["aaa", "(aa|a)(a*)", 2, "1 3 9\n0:1:1:1:[aaa]:1:3\n1:1:1:1:[aa]:1:2\n2:1:1:1:[a]:3:1\n"],
  ["aaaa", "((a|aa)+)(a?)", 3, "1 4 12\n0:1:1:1:[aaaa]:1:4\n1:1:1:1:[aaaa]:1:4\n2:1:1:1:[a]:4:1\n3:1:1:1:[]:5:0\n"],
  ["aa", "(a?|aa)(a?)", 2, "1 2 9\n0:1:1:1:[aa]:1:2\n1:1:1:1:[a]:1:1\n2:1:1:1:[a]:2:1\n"],
] as const) test(`GNU awk alternative captures: /${pattern}/ on ${input}`, async () => {
  const source = `BEGIN { match("${input}", /${pattern}/, m); print RSTART,RLENGTH,length(m); for(i=0;i<=${groups};i++) { printf "%d:%d:%d:%d",i,(i in m),((i,"start") in m),((i,"length") in m); if(i in m) printf ":[%s]:%d:%d",m[i],m[i,"start"],m[i,"length"]; print "" } }`;
  assert.deepEqual(await run(source), { exitCode: 0, stdout, stderr: "" });
});

for (const [source, maxArrayEntries] of [
  ['match("aa", /a(a)/, a)', 6],
  ['split(" a b ", a, " ", s)', 5],
] as const) test(`array metadata counts toward entry limits: ${source}`, async () => {
  const result = await run(`BEGIN { ${source} }`, { maxArrayEntries });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /array entry limit exceeded/);
});

test("replacing and deleting capture metadata releases its quota", async () => {
  assert.deepEqual(await run('BEGIN { for(i=0;i<10;i++) { match("aa", /a(a)/, a); match("aa", /a(a)/, a); delete a }; print "ok" }', { maxArrayEntries: 7, maxRetainedBytes: 128 }),
    { exitCode: 0, stdout: "ok\n", stderr: "" });
});

for (const source of [
  'SUBSEP="' + "x".repeat(80) + '"; match("aa", /a(a)/, a)',
  'split("' + " ".repeat(100) + 'a ", a, " ", s)',
]) test(`array metadata counts toward retained text limits: ${source}`, async () => {
  const result = await run(`BEGIN { ${source} }`, { maxRetainedBytes: 128 });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /retained text limit exceeded/);
});

test("replacing and deleting whitespace boundaries releases their quota", async () => {
  assert.deepEqual(await run('BEGIN { for(i=0;i<10;i++) { split(" a b ",a," ",s); split(" a b ",a," ",s); delete a; delete s }; print "ok" }', { maxArrayEntries: 6, maxRetainedBytes: 40 }),
    { exitCode: 0, stdout: "ok\n", stderr: "" });
});

test("empty split separators fit exactly six array entries", async () => {
  assert.deepEqual(await run('BEGIN { print split("abc",a,"",s),length(s),(1 in s),(2 in s) }', { maxArrayEntries: 6 }),
    { exitCode: 0, stdout: "3 2 1 1\n", stderr: "" });
});

// GNU awk 5.2.1, LC_ALL=C: last participating capture text and positions.
for (const [pattern, input, stdout] of [
  ["(a(b)?)+", "aaabaaa", "1 1 7 9\n0 [aaabaaa] 1 7\n1 [a] 7 1\n2 [b] 4 1\n"],
  ["(a(b)?)+", "aba", "1 1 3 9\n0 [aba] 1 3\n1 [a] 3 1\n2 [b] 2 1\n"],
  ["(a(b)?)+", "aaa", "1 1 3 6\n0 [aaa] 1 3\n1 [a] 3 1\n"],
  ["(a(b)?)+", "abaa", "1 1 4 9\n0 [abaa] 1 4\n1 [a] 4 1\n2 [b] 2 1\n"],
  ["(a(b)?)*", "aaabaaa", "1 1 7 9\n0 [aaabaaa] 1 7\n1 [a] 7 1\n2 [b] 4 1\n"],
  ["(a(b)?)*", "aba", "1 1 3 9\n0 [aba] 1 3\n1 [a] 3 1\n2 [b] 2 1\n"],
  ["(a(b)?)*", "aaa", "1 1 3 6\n0 [aaa] 1 3\n1 [a] 3 1\n"],
  ["(a(b)?)*", "abaa", "1 1 4 9\n0 [abaa] 1 4\n1 [a] 4 1\n2 [b] 2 1\n"],
  ["((b)|a)+", "aaabaaa", "1 1 7 9\n0 [aaabaaa] 1 7\n1 [a] 7 1\n2 [b] 4 1\n"],
  ["((b)|a)+", "aba", "1 1 3 9\n0 [aba] 1 3\n1 [a] 3 1\n2 [b] 2 1\n"],
  ["((b)|a)+", "baa", "1 1 3 9\n0 [baa] 1 3\n1 [a] 3 1\n2 [b] 1 1\n"],
  ["((b)|a)+", "ba", "1 1 2 9\n0 [ba] 1 2\n1 [a] 2 1\n2 [b] 1 1\n"],
  ["((b)|a)+", "aaa", "1 1 3 6\n0 [aaa] 1 3\n1 [a] 3 1\n"],
  ["((b)|a)+", "abaa", "1 1 4 9\n0 [abaa] 1 4\n1 [a] 4 1\n2 [b] 2 1\n"],
 ] as const) test(`GNU awk repeated captures: /${pattern}/ on ${input}`, async () => {
  const source = `BEGIN { a["old"]=1; r=match("${input}", /${pattern}/, a); print r,RSTART,RLENGTH,length(a); for(i=0;i<=4;i++) if(i in a) print i,"["a[i]"]",a[i,"start"],a[i,"length"] }`;
  assert.deepEqual(await run(source), { exitCode: 0, stdout, stderr: "" });
});

test("repeated captures exclude failed branches and clear between matches", async () => {
  const source = 'BEGIN { match("abca", /(a(b)?c|a)+/, a); print a[2],a[2,"start"],a[2,"length"]; match("aba", /(a(b)?c|a)+/, a); print length(a),(2 in a),((2,"start") in a),((2,"length") in a); print match("z", /(a(b)?)+/, a),length(a) }';
  assert.deepEqual(await run(source), { exitCode: 0, stdout: "b 2 1\n6 0 0 0\n0 0\n", stderr: "" });
});

test("retained inner captures count toward array admission and release on deletion", async () => {
  const source = 'BEGIN { for(i=0;i<4;i++) { match("aba", /(a(b)?)+/, a); delete a }; print "ok" }';
  const rejected = await run(source, { maxArrayEntries: 9 });
  assert.equal(rejected.exitCode, 2);
  assert.match(rejected.stderr, /array entry limit exceeded/);
  assert.deepEqual(await run(source, { maxArrayEntries: 10, maxRetainedBytes: 128 }),
    { exitCode: 0, stdout: "ok\n", stderr: "" });
});

test("retained inner capture text counts toward text admission", async () => {
  const result = await run('BEGIN { match("a' + "b".repeat(40) + 'a", /(a(b+)?)+/, a) }', { maxRetainedBytes: 128 });
  assert.equal(result.exitCode, 2);
  assert.match(result.stderr, /retained text limit exceeded/);
});
