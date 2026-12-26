import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { mkdirFusePath, readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createCommandArguments, toByteSource } from "safe-bash-contracts";
import { createAwkCommand, type AwkLimits } from "./index.js";

async function run(args: string[], { files = {}, env = {}, limits = {}, stdin = "" }: {
  files?: Record<string, string>; env?: Record<string, string>; limits?: AwkLimits; stdin?: string;
} = {}) {
  const fs = createMemoryFuseFileSystem();
  let stdout = "", stderr = "";
  try {
    for (const [path, contents] of Object.entries(files)) {
      await mkdirFusePath(fs, path.slice(0, path.lastIndexOf("/")) || "/", { recursive: true });
      await writeFuseFile(fs, path, new TextEncoder().encode(contents));
    }
    const values = createCommandArguments(args);
    const result = await createAwkCommand(limits).execute({
      command: "awk", args: values.args, argumentValues: values, cwd: "/", env, fs,
      stdin: toByteSource(stdin), signal: new AbortController().signal,
      stdout: { async write(chunk) { stdout += new TextDecoder().decode(chunk); } },
      stderr: { async write(chunk) { stderr += new TextDecoder().decode(chunk); } },
    });
    const outputFiles: Record<string, string> = {};
    for (const path of ["/profile", "/pretty", "/effect"]) {
      try { outputFiles[path] = new TextDecoder().decode(await readFuseFile(fs, path)); }
      catch (error) { if ((error as { code?: string }).code !== "ENOENT") throw error; }
    }
    return { ...result, stdout, stderr, files: outputFiles };
  } finally { await fs.destroy(); }
}

for (const flag of ["--version", "-V"]) test(`${flag} identifies the portable implementation without a program`, async () => {
  const result = await run([flag]);
  assert.equal(result.exitCode, 0);
  assert.match(result.stdout, /Safe Bash awk/);
  assert.match(result.stdout, /binary64/);
  assert.equal(result.stderr, "");
});

// GNU awk 5.2.1 reference: compatibility modes use decimal constants, ordinary
// IGNORECASE/FPAT/FIELDWIDTHS variables, and a single-character RS.
for (const flag of ["--posix", "-P", "--traditional", "-c"]) test(`${flag} changes language and record semantics`, async () => {
  const result = await run([flag, 'BEGIN { IGNORECASE=1; FPAT="[a-z]+"; FIELDWIDTHS="1 1"; RS="::"; print 010, 0x10, ("a"=="A") } { print NF, $1 }'], { stdin: "ab cd::ef gh" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "10 0 0\n2 ab\n0 \n2 ef\n");
  assert.match(result.stderr, /IGNORECASE.*extension/);
  const extension = await run([flag, 'BEGIN { switch(1) { case 1: print "wrong" } }']);
  assert.notEqual(extension.exitCode, 0);
  assert.equal(extension.stdout, "");
});

for (const flag of ["--lint", "-L", "--lint=invalid", "--lint=no-ext"]) test(`${flag} accepts portable code`, async () => {
  const result = await run([flag, 'BEGIN { print length("abc") }']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "3\n");
  assert.equal(result.stderr, "");
});

test("lint diagnoses extensions and fatal lint prevents all effects", async () => {
  const source = 'BEGIN { print typeof(1) > "/effect" }';
  const warning = await run(["--lint", source]);
  assert.equal(warning.exitCode, 0);
  assert.match(warning.stderr, /typeof.*extension/);
  assert.equal(warning.files["/effect"], "number\n");
  const fatal = await run(["--lint=fatal", source]);
  assert.notEqual(fatal.exitCode, 0);
  assert.match(fatal.stderr, /typeof.*extension/);
  assert.deepEqual(fatal.files, {});
  assert.equal((await run(["--lint=no-ext", source])).stderr, "");
});

// GNU awk 5.2.1: diagnose multicharacter RS when it is assigned, before input.
for (const assignment of ['RS="bc"', 'RS=substr("abcd",2,2)', 'RS=9; RS++']) {
  test(`lint diagnoses a multicharacter RS once: ${assignment}`, async () => {
    const source = `BEGIN { ${assignment}; RS="bc" } { print NR,$0 }`;
    const result = await run(["--lint", source], { stdin: "ab\ncd\n" });
    assert.deepEqual(result, {
      exitCode: 0, stdout: "1 ab\ncd\n\n",
      stderr: "awk: warning: multicharacter value of `RS' is a gawk extension\n", files: {},
    });
  });

  test(`fatal lint stops at a multicharacter RS assignment: ${assignment}`, async () => {
    const source = `BEGIN { ${assignment}; print "wrong" > "/effect" } { print NR,$0 }`;
    const result = await run(["--lint=fatal", source], { stdin: "ab\ncd\n" });
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /multicharacter value of `RS' is a gawk extension/);
    assert.deepEqual(result.files, {});
  });
}

for (const flags of [[], ["--lint=no-ext"], ["--lint=invalid"]]) {
  test(`multicharacter RS stays quiet without extension lint: ${flags.join(" ")}`, async () => {
    assert.deepEqual(await run([...flags, 'BEGIN { RS="bc" } { print NR,$0 }'], { stdin: "ab\ncd\n" }), {
      exitCode: 0, stdout: "1 ab\ncd\n\n", stderr: "", files: {},
    });
  });
}

for (const separator of ["", "c"]) {
  test(`fatal lint accepts portable RS ${JSON.stringify(separator)}`, async () => {
    assert.deepEqual(await run(["--lint=fatal", `BEGIN { RS="${separator}"; print "ok" }`]), {
      exitCode: 0, stdout: "ok\n", stderr: "", files: {},
    });
  });
}

test("RS lint diagnostics respect the text buffer limit", async () => {
  const result = await run(["--lint", 'BEGIN { RS="bc" }'], { limits: { maxBufferBytes: 60 } });
  assert.equal(result.exitCode, 2);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /text buffer limit exceeded/);
});

for (const flag of ["--bignum", "-M"]) test(`${flag} explicitly reports the build's lack of MPFR`, async () => {
  const result = await run([flag, "BEGIN { print 1+2 }"]);
  // GNU awk builds without MPFR warn and continue with binary64 arithmetic.
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "3\n");
  assert.match(result.stderr, /MPFR.*ignored/);
});

const libraries = { "/lib/math.awk": 'function twice(x) { return x*2 }', "/main.awk": 'BEGIN { print twice(4) }' };
// Recorded GNU awk 5.2.1 outputs: each source starts in awk; includes restore
// the namespace of their caller. No native reference tools run in CI.
for (const [name, main, helper, stdout] of [
  ["include starts in awk", '@namespace "app"\n@include "helper"\n@namespace "awk"\nBEGIN { print helper() }', 'function helper() { return 7 }', "7\n"],
  ["include restores caller", '@namespace "app"\n@include "helper"\nfunction caller() { return 9 }\nBEGIN { print lib::helper(), app::caller() }', '@namespace "lib"\nfunction helper() { return 7 }', "7 9\n"],
  ["explicit awk include control", '@namespace "app"\n@include "helper"\n@namespace "awk"\nBEGIN { print helper() }', '@namespace "awk"\nfunction helper() { return 7 }', "7\n"],
  ["nested and repeated includes", '@namespace "app"\n@include "helper"\n@include "helper"\nfunction caller() { return 9 }\nBEGIN { print lib::helper(), app::caller() }', '@namespace "lib"\n@include "leaf"\nfunction helper() { return awk::leaf() }', "7 9\n"],
] as const) test(`source namespace: ${name}`, async () => {
  assert.deepEqual(await run(["-f", "/main.awk"], {
    files: { "/main.awk": main, "/lib/helper.awk": helper, "/lib/leaf.awk": 'function leaf() { return 7 }' },
    env: { AWKPATH: "/missing:/lib" },
  }), { exitCode: 0, stdout, stderr: "", files: {} });
});

const namespaceFirst = '@namespace "app"\nfunction first() { return 7 }';
const namespaceSecond = 'function second() { return 9 }\nBEGIN { print app::first(), awk::second() }';
for (const args of [
  ["-f", "/first.awk", "-f", "/second.awk"],
  ["-e", namespaceFirst, "-e", namespaceSecond],
  ["-i", "/first.awk", namespaceSecond],
  ["-e", namespaceFirst, "-e", "", "-f", "/second.awk"],
]) test(`separate sources reset namespace: ${args.join(" ")}`, async () => {
  assert.deepEqual(await run(args, { files: { "/first.awk": namespaceFirst, "/second.awk": namespaceSecond } }),
    { exitCode: 0, stdout: "7 9\n", stderr: "", files: {} });
});

for (const args of [
  ["-i", "math", "-f", "/main.awk"],
  ["-f", "math", "-e", 'BEGIN { print twice(4) }'],
  ['@include "math"\n@include "math"\nBEGIN { print twice(4) }'],
]) test(`AWKPATH and .awk fallback: ${args[0]}`, async () => {
  assert.deepEqual(await run(args, { files: libraries, env: { AWKPATH: "/missing:/lib" } }),
    { exitCode: 0, stdout: "8\n", stderr: "", files: {} });
});

test("AWKPATH empty components select cwd and explicit paths bypass search", async () => {
  const files = { "/main.awk": 'BEGIN { print "cwd" }', "/lib/main.awk": 'BEGIN { print "lib" }' };
  assert.equal((await run(["-f", "main.awk"], { files, env: { AWKPATH: ":/lib" } })).stdout, "cwd\n");
  assert.equal((await run(["-f", "main.awk"], { files, env: { AWKPATH: "/lib:" } })).stdout, "lib\n");
  assert.equal((await run(["-f", "./main.awk"], { files, env: { AWKPATH: "/lib" } })).stdout, "cwd\n");
});

test("AWKPATH does not bypass work or aggregate source limits", async () => {
  const result = await run(["-i", "math", "-f", "/main.awk"], { files: libraries, env: { AWKPATH: "/lib" }, limits: { maxBufferBytes: 40 } });
  assert.notEqual(result.exitCode, 0);
  assert.equal(result.stdout, "");
  assert.match(result.stderr, /limit exceeded/);
  assert.match((await run(["-f", "missing"], { env: { AWKPATH: "/a:/b:/c:/d" }, limits: { maxSteps: 2 } })).stderr, /step limit/);
});

test("profiles annotate individual statements, including unexecuted branches", async () => {
  const result = await run(["--profile=/profile", 'BEGIN { for(i=0;i<3;i++) { print "first"; if(i==1) print "second"; if(0) print "never" } }']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "first\nfirst\nsecond\nfirst\n");
  assert.match(result.files["/profile"]!, /3\s+print "first"/);
  assert.match(result.files["/profile"]!, /1\s+print "second"/);
  assert.match(result.files["/profile"]!, /0\s+print "never"/);
  assert.doesNotMatch(result.files["/profile"]!, /aggregate/);
});

test("batch debugger lists source, breaks, inspects variables, steps and continues", async () => {
  const result = await run(["--debug=/commands", "-f", "/main.awk"], { files: {
    "/main.awk": 'BEGIN {\nx=1\nx++\nprint x\n}',
    "/commands": 'list\nbreak 3\nrun\nprint x\nstep\nprint x\ncontinue\nquit\n',
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.match(result.stdout, /3\s+x\+\+/);
  assert.match(result.stdout, /x = 1/);
  assert.match(result.stdout, /x = 2/);
  assert.match(result.stdout, /2\n/);
});

test("batch quit at a breakpoint prevents later effects", async () => {
  const result = await run(["-D/commands", "-f", "/main.awk"], { files: {
    "/main.awk": 'BEGIN {\nx=1\nprint "wrong" > "/effect"\n}',
    "/commands": 'break 3\nrun\nquit\n',
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.deepEqual(result.files, {});
});

for (const flag of ["--lint", "--lint=invalid", "--lint=no-ext", "--lint=fatal"]) test(`${flag} diagnoses uninitialized reads`, async () => {
  const result = await run([flag, 'BEGIN { print missing > "/effect" }']);
  assert.match(result.stderr, /uninitialized variable.*missing/);
  if (flag.endsWith("fatal")) {
    assert.notEqual(result.exitCode, 0);
    assert.deepEqual(result.files, {});
  } else {
    assert.equal(result.exitCode, 0);
    assert.equal(result.files["/effect"], "\n");
  }
});

for (const flag of ["--posix", "--traditional"]) test(`${flag} makes GNU symbol tables ordinary variables`, async () => {
  const result = await run([flag, 'BEGIN { SYMTAB=1; FUNCTAB=2; print SYMTAB, FUNCTAB }']);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "1 2\n");
});

test("program stdin, --exec operand assignments and -v still work", async () => {
  assert.equal((await run(["-f", "-"], { stdin: 'BEGIN { print "stdin" }' })).stdout, "stdin\n");
  const result = await run(["-v", "x=start", "--exec", "/main.awk", "x=file"], {
    files: { "/main.awk": '{ print x, $0 }', "/x=file": "input" },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "start input\n");
});

test("debugger inspection and profiles preserve work and buffer limits", async () => {
  for (const args of [["--profile=/profile", 'BEGIN { for(i=0;i<100;i++) print i }'], ["--debug=/commands", "-f", "/main.awk"]]) {
    const result = await run(args, { limits: { maxSteps: 80 }, files: { "/main.awk": 'BEGIN { print 1 }', "/commands": "list\n".repeat(20) + "run\n" } });
    assert.notEqual(result.exitCode, 0);
    assert.match(result.stderr, /step limit/);
  }
  const result = await run(["--debug=/commands", "-f", "/main.awk"], { limits: { maxBufferBytes: 40 }, files: { "/main.awk": 'BEGIN { print 1 }', "/commands": "list\n".repeat(20) } });
  assert.notEqual(result.exitCode, 0);
  assert.match(result.stderr, /buffer limit/);
});

for (const flag of ["--posix", "--traditional"]) test(`${flag} preserves ordinary RT and ARGIND across reads and getline in functions`, async () => {
  const result = await run([flag, 'function read() { getline x; print x } BEGIN { print "[" FPAT "]"; RT="kept"; ARGIND=9; RS="::"; read() } { print "[" $0 "]", RT, ARGIND }'], { stdin: "ab::cd" });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "[]\nab\n[] kept 9\n[cd] kept 9\n");
});

test("debugger can stop before a rule's implicit print", async () => {
  const result = await run(["-D/commands", "-f", "/main.awk"], { stdin: "record\n", files: {
    "/main.awk": "1\n", "/commands": "break 1\nrun\nquit\n",
  } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "");
});

// GNU gawk 5.3.2: missing data operands are fatal (status 2).
for (const args of [
  ["{ print }", "/missing.txt"],
  ["-F:", "{ print }", "/missing.txt"],
  ["BEGINFILE {} { print }", "/missing.txt"],
]) test(`missing data operand is fatal: ${args[0]}`, async () => {
  const result = await run(args);
  assert.deepEqual(result, {
    exitCode: 2, stdout: "",
    stderr: "awk: fatal: cannot open file `/missing.txt' for reading: No such file or directory\n",
    files: {},
  });
});

test("valid data operands still read their records", async () => {
  assert.deepEqual(await run(["{ print }", "/a"], { files: { "/a": "one\ntwo\n" } }), {
    exitCode: 0, stdout: "one\ntwo\n", stderr: "", files: {},
  });
});
