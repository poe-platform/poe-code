import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import {readFileSync} from "node:fs";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { createCommandArguments, toByteSource, type CommandDefinition, type ByteSource } from "safe-bash-contracts";
import { createAwkCommand, createAwkCommands, awkCommands } from "./index.js";

// gnu-numeric records GNU awk 5.2.1 with LC_ALL=C. No native tool runs in tests.
for (const fixture of ["strtonum", "comparisons", "numbers", "arithmetic", "nonfinite", "bitwise", "integer", "formats", "gnu-numeric"]) for (const entry of JSON.parse(readFileSync(new URL(`../tests/${fixture}.json`, import.meta.url), "utf8")) as {name: string; program: string; stdin: string; stdout: string}[]) {
  test(`${fixture} follows GNU awk: ${entry.name}`, async () => {
    const result = await run(createAwkCommand(), [entry.program], entry.stdin);
    assert.deepEqual(result, {exitCode: 0, stdout: entry.stdout, stderr: ""});
  });
}

async function run(command: CommandDefinition, args: string[], input: string | ByteSource = "", env: Record<string, string> = {}) {
  const values = createCommandArguments(args);
  let stdout = "", stderr = "";
  const result = await command.execute({
    command: command.name, args: values.args, argumentValues: values, cwd: "/", env,
    fs: createMemoryFuseFileSystem(), stdin: typeof input === "string" ? toByteSource(input) : input,
    stdout: { async write(bytes) { stdout += new TextDecoder().decode(bytes); } },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
    signal: new AbortController().signal,
  });
  return { ...result, stdout, stderr };
}

test("standalone awk works with only portable filesystem and command contracts", async () => {
  assert.equal(createAwkCommand().name, "awk");
  assert.ok(createAwkCommands().some(command => command.name === "awk"));
  assert.equal(awkCommands().name, "awk-commands");
  const result = await run(createAwkCommand(), ["{ print $2 }"], "left right\n");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "right\n");
});

for (const [name, program] of [
  ["function parameters", "function f(x,\n   y) { return x + y }\nBEGIN { print f(1, 2) }"],
  ["call arguments", "function f(x, y) { return x + y }\nBEGIN { print f(1,\n  2) }"],
  ["parameters and arguments", "function f(x,\n   y) { return x + y }\nBEGIN { print f(1,\n  2) }"],
  ["local parameters with comments and blank lines", "function f(x, # locals\n\n   y,\n   z) { y = 1; z = 2; return x + y + z }\nBEGIN { print f(0) }"],
] as const) test(`awk allows newlines after commas in ${name}`, async () => {
  const result = await run(createAwkCommand(), [program]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "3\n");
  assert.equal(result.stderr, "");
});

for (const [args, input, expected] of [
  [["{ print $1 + 0 }"], "0x10\n", "0\n"],
  [["-v", "m=0x10", "BEGIN { print m + 0 }"], "", "0\n"],
  [[String.raw`BEGIN { printf "%d\n", "0x1A" }`], "", "0\n"],
] as const) test(`awk converts hexadecimal-looking strings using decimal prefixes: ${args.join(" ")}`, async () => {
  const result = await run(createAwkCommand(), [...args], input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, "");
});

for (const [program, expected] of [
  ['BEGIN { printf "%.0f %.0f %.1f\\n", 0.5, 2.5, 0.25 }', "0 2 0.2\n"],
  ['BEGIN { OFMT="%.0f"; print 2.5 }', "2\n"],
  ['BEGIN { CONVFMT="%.1f"; x=0.25 ""; print x }', "0.2\n"],
  ['BEGIN { print sprintf("%.0e %.1g %.0E %.1G", 2.5, 2.5, 2.5, 2.5) }', "2e+00 2 2E+00 2\n"],
] as const) test(`awk rounds exact floating-point ties to even: ${program}`, async () => {
  const result = await run(createAwkCommand(), [program]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
  assert.equal(result.stderr, "");
});

for (const [value, expected] of [
  [-2, "18446744073709551614|fffffffffffffffe|FFFFFFFFFFFFFFFE|1777777777777777777776|0xfffffffffffffffe|01777777777777777777776|18446744073709551614|18446744073709551614|-2"],
  [-1, "18446744073709551615|ffffffffffffffff|FFFFFFFFFFFFFFFF|1777777777777777777777|0xffffffffffffffff|01777777777777777777777|18446744073709551615|18446744073709551615|-1"],
  [-0.5, "0|0|0|0|0x0|00|0|00000|0"],
  [0, "0|0|0|0|0|0||00000|0"],
  [1, "1|1|1|1|0x1|01|1|00001|1"],
] as const) {
  for (const output of ['printf format, x, x, x, x, x, x, x, x, x', 'print sprintf(format, x, x, x, x, x, x, x, x, x)']) {
    test(`unsigned formatting follows GNU conversion: ${output}, ${value}`, async () => {
      const program = `BEGIN { x = ${value}; format = "%u|%x|%X|%o|%#x|%#o|%.0u|%05u|%d"; ${output} }`;
      const result = await run(createAwkCommand(), [program]);
      assert.equal(result.exitCode, 0, result.stderr);
      assert.equal(result.stdout, expected + (output.startsWith("print ") ? "\n" : ""));
      assert.equal(result.stderr, "");
    });
  }
}

for (const [program, expected] of [
  ['BEGIN { x = 1e300 * 1e300; print x; print log(0) }', "+inf\n-inf\n"],
  ['BEGIN { print 2 ^ 1024; print exp(1000) }', "+inf\n+inf\n"],
  // Arithmetic NaN signs depend on the host; all other output stays exact.
  ['BEGIN { x=1e300; x*=x; print x, -x, x-x, x/x, 0*x; print "after" }', /^\+inf -inf [+-]nan [+-]nan [+-]nan\nafter\n$(?!\n)/],
  ['BEGIN { print 1e999, -1e999 }', "+inf -inf\n"],
  ['BEGIN { printf "%d|%u|%x|%+g\\n", exp(1000), log(0), sqrt(-1), exp(1000) }', /^\+inf\|-inf\|[+-]nan\|\+inf\n$(?!\n)/],
  ['BEGIN { print int("1e999"), int("-1e999"), int(sqrt(-1)) }', /^\+inf -inf [+-]nan\n$(?!\n)/],
  ['BEGIN { print sqrt(-1) }', /^[+-]nan\n$(?!\n)/],
  ['BEGIN { print log(0) }', "-inf\n"],
  ['BEGIN { print log(-1) }', /^[+-]nan\n$(?!\n)/],
  ['BEGIN { print exp(1000) }', "+inf\n"],
  ['BEGIN { x=exp(1000); print x, "value=" x, log(x), sin(x) }', /^\+inf value=\+inf \+inf [+-]nan\n$(?!\n)/],
  ['BEGIN { printf "%#f|%010f|%+g|%G|%.101g\\n", exp(1000), exp(1000), sqrt(-1), log(0), exp(1000) }', /^\+inf\| {6}\+inf\|[+-]nan\|-INF\|\+inf\n$(?!\n)/],
] as const) test(`awk preserves non-finite math results: ${program}`, async () => {
  const result = await run(createAwkCommand(), [program]);
  assert.equal(result.exitCode, 0, result.stderr);
  if (typeof expected === "string") assert.equal(result.stdout, expected);
  else assert.match(result.stdout, expected);
  assert.equal(result.stderr, "");
});

for (const [program, input, expected] of [
  ['BEGIN { x="seed"; r=getline x; print r,"["x"]",NR,FNR }', "", "0 [seed] 0 0\n"],
  ['BEGIN { x="seed"; r=getline x; print r,"["x"]",NR,FNR; r=getline x; print r,"["x"]",NR,FNR }', "a\n", "1 [a] 1 1\n0 [a] 1 1\n"],
  ['{ x="seed"; r=getline x; print r,"["x"]",NR,FNR,$0 }', "a\n", "0 [seed] 1 1 a\n"],
  ['BEGIN { i=0; a[0]="seed"; r=getline a[i++]; print r,i,length(a),"["a[0]"]" }', "", "0 1 1 [seed]\n"],
  ['BEGIN { $0="left right"; i=1; r=getline $(i++); print r,i,NF,$0 }', "", "0 2 2 left right\n"],
  ['BEGIN { $0="seed"; r=getline; print r,"["$0"]",NF }', "", "0 [seed] 1\n"],
] as const) test(`getline preserves its target at stdin EOF: ${program}`, async () => {
  const result = await run(createAwkCommand(), [program], input);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
});

for (const [program, expected] of [
  ['BEGIN { a = "hello"; b = a ("-") "world"; print b }', "hello-world\n"],
  ['BEGIN { prefix = "value="; x = 2; print prefix (x + 1) }', "value=3\n"],
  ['BEGIN { a = "left"; b = 1; c = "right"; print a (b ? "," : "") c }', "left,right\n"],
  ['BEGIN { a = "hello"; print a\t("world") }', "helloworld\n"],
  ['function wrap(x) { return "[" x "]" } BEGIN { print wrap("ok") }', "[ok]\n"],
  ['BEGIN { print length ("abc"), substr ("abcd", 2, 2), sqrt (9) }', "3 bc 3\n"],
] as const) test(`awk distinguishes concatenation from function calls: ${program}`, async () => {
  const result = await run(createAwkCommand(), [program]);
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, expected);
});

for (const redirect of ["", " > \"/dev/stdout\""]) {
  for (const [expression, expected] of [
    ['(OFS=":"), "b"', "::b\n"],
    ['"a", (ORS="!\\n")', "a !\n!\n"],
    ['(OFMT="%.2f"), 1/3', "%.2f 0.33\n"],
    ['1/3, (OFMT="%.2f"), 1/3', "0.333333 %.2f 0.33\n"],
  ]) test(`print observes argument side effects: ${expression}${redirect}`, async () => {
    const result = await run(createAwkCommand(), [`BEGIN { print ${expression}${redirect} }`]);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  });
}

for (const [program, expected] of [
  ['{ sub(/a.b/, "MATCH"); print }', "MATCH\n"],
  ['{ sub(/a..+b/, "MATCH"); print }', "a😀b\n"],
  ['{ p="a.b"; sub(p, "MATCH"); print }', "MATCH\n"],
] as const) test(`awk matches UTF-8 characters: ${program}`, async () => {
  const command = createAwkCommand();
  for (const env of [{}, { LC_ALL: "C.UTF-8" }]) {
    const result = await run(command, [program], "a😀b\n", env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

test("awk byte options and C locale override UTF-8 matching with cached programs", async () => {
  const command = createAwkCommand(), program = '{ sub(/a.b/, "MATCH"); print }';
  for (const [args, env, expected] of [
    [[program], {}, "MATCH\n"], [["-b", program], {}, "a😀b\n"],
    [["--characters-as-bytes", program], {LC_ALL:"C.UTF-8"}, "a😀b\n"],
    [[program], {LC_ALL:"C"}, "a😀b\n"], [[program], {}, "MATCH\n"],
  ] as const) {
    const result = await run(command, [...args], "a😀b\n", env);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
});

// Exercise file input through the same native core supplied to commands.
async function runMemoryAwk(args: string[], files: Record<string, string>, env: Record<string, string> = {}, fs = createMemoryFuseFileSystem()) {
  for (const [path, contents] of Object.entries(files)) await writeFuseFile(fs, path, new TextEncoder().encode(contents));
  const values = createCommandArguments(args);
  let stdout = "", stderr = "", reads = 0;
  const capture = (bytes: Uint8Array) => { stdout += new TextDecoder().decode(bytes); return true; };
  const result = await createAwkCommand().execute({
    command: "awk", args: values.args, argumentValues: values, cwd: "/", env, fs: { ...fs, async read(...args) { reads++; return fs.read(...args); } },
    stdin: toByteSource(""), signal: new AbortController().signal,
    stdout: {
      async write(bytes) { capture(bytes); },
      ...{ writeSync: capture, writeRangeSync(bytes: Uint8Array, length: number) { return capture(bytes.subarray(0, length)); } },
    },
    stderr: { async write(bytes) { stderr += new TextDecoder().decode(bytes); } },
  });
  assert.equal(result.exitCode, 0, stderr);
  assert.ok(reads > 0, "native file reader exercised");
  return stdout;
}

for (const flags of [[], ["--trace"]]) {
  test(`awk index handles empty strings with ${flags.length ? "slow" : "fast"} execution`, async () => {
    const program = 'BEGIN { print index("", ""), index("abc", ""), index("", "a") } { print index($0, ""), index($0, "a") }';
    assert.equal(await runMemoryAwk([...flags, "-F:", program, "/data"], {
      "/data": "\nabc\n",
    }), "0 1 0\n0 0\n1 1\n");
  });
}

test("awk appends exactly once per invocation, including the first fast execution", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.txt", new TextEncoder().encode("a:10:20\nb:30:40\n".repeat(40)));
  const args = ["-F:", '{ s += $3; c++ } END { print s >> "/append.txt" }', "/data.txt"];
  for (let invocation = 1; invocation <= 3; invocation++) {
    assert.equal(await runMemoryAwk(args, {}, {}, fs), "");
    assert.equal(new TextDecoder().decode(await readFuseFile(fs, "/append.txt")), "2400\n".repeat(invocation));
  }
});

test("awk repeated identical file bytes observe output, environment and filename spelling", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.txt", new TextEncoder().encode("a:10:20\nb:30:40\n".repeat(40)));
  for (let invocation = 0; invocation < 3; invocation++) {
    assert.equal(await runMemoryAwk(["-F:", "{ s += $3; c++ } END { print s, c }", "/data.txt"], {}, {}, fs), "2400 80\n");
  }
  const program = String.raw`{ s += $3 } END { printf "%s %s %d\n", ENVIRON["MODE"], FILENAME, s }`;
  for (const [mode, path] of [["prod", "/data.txt"], ["dev", "data.txt"], ["prod", "/data.txt"]]) {
    assert.equal(await runMemoryAwk(["-F:", program, path!], {}, { MODE: mode! }, fs), `${mode} ${path} 2400\n`);
  }
});

test("awk srand without arguments observes the clock on each invocation", async t => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/data.txt", new TextEncoder().encode("a:10:20\n".repeat(80)));
  let now = 1000;
  t.mock.method(Date, "now", () => now);
  const args = ["-F:", String.raw`{ s += $3 } END { srand(); printf "%.9f\n", rand() }`, "/data.txt"];
  const first = await runMemoryAwk(args, {}, {}, fs);
  now = 2000;
  const second = await runMemoryAwk(args, {}, {}, fs);
  assert.notEqual(first, second);
  now = 1000;
  assert.equal(await runMemoryAwk(args, {}, {}, fs), first);
});

for (const length of [255, 256, 257, 300, 1024]) {
  for (const flags of [[], ["--trace"]]) test(`awk BEGIN reads ${length}-byte memory files with ${flags.join(" ") || "normal execution"}`, async () => {
    const contents = "10\n".repeat(Math.floor(length / 3)) + " ".repeat(length % 3);
    const records = Math.ceil(length / 3);
    const sum = Math.floor(length / 3) * 10;
    assert.equal(await runMemoryAwk([...flags, 'BEGIN { sum=0 } { sum += $1 } END { print NR, sum }', "/first", "/second"], {
      "/first": contents, "/second": contents,
    }), `${records * 2} ${sum * 2}\n`);
  });
}

for (const output of ['print x', 'printf "%s\\n", x', 'printf "%s %s %s\\n", ENVIRON["SECRET_KEY"], FILENAME, x']) {
  test(`awk repeated memory files preserve invocation output: ${output}`, async () => {
    const program = `{ x += $3 } END { ${output} }`;
    for (const tenant of ["A", "B", "A"]) {
      const path = `/tenant${tenant}.txt`;
      const actual = await runMemoryAwk(["-F:", program, path], { [path]: "a:b:5\n".repeat(100) }, { SECRET_KEY: `secret-${tenant}` });
      assert.equal(actual, output.includes("ENVIRON") ? `secret-${tenant} ${path} 500\n` : "500\n");
    }
  });
}

for (const ending of ["\n", ""]) {
  test(`awk memory-file sums exceed signed 32-bit range and retain the final record (ending ${JSON.stringify(ending)})`, async () => {
    const contents = "a,b,800000000\n".repeat(19) + `a,b,800000000${ending}`;
    assert.equal(await runMemoryAwk([
      "-F,", "{ sum += $3; cnt++ } END { print sum, cnt, NF, $0, $1, $3 }", "/data.csv",
    ], { "/data.csv": contents }), "16000000000 20 3 a,b,800000000 a 800000000\n");
  });

  test(`awk END observes the final unmatched memory-file record (ending ${JSON.stringify(ending)})`, async () => {
    const contents = "a,10,20,30\n".repeat(29) + `b,99,88${ending}`;
    assert.equal(await runMemoryAwk([
      "-F,", "/^a/ { cnt++ } END { print cnt, NF, $0, $1, $3, NR, FNR }", "/data.csv",
    ], { "/data.csv": contents }), "29 3 b,99,88 b 88 30 30\n");
  });
}

test("awk memory-file accumulation preserves large initial values across files", async () => {
  assert.equal(await runMemoryAwk([
    "-F,", "BEGIN { sum=2147483647; cnt=2147483647 } { sum += $3; cnt++ } END { print sum, cnt, NF, $0 }",
    "/first.csv", "/second.csv",
  ], {
    "/first.csv": "a,b,800000000\n".repeat(20),
    "/second.csv": "x,y,800000000\n".repeat(20),
  }), "34147483647 2147483687 3 x,y,800000000\n");
});

for (const flag of ["--help", "-h"]) test(`awk ${flag} prints usage`, async () => {
 const result = await run(createAwkCommand(), [flag]);
 assert.equal(result.exitCode, 0, result.stderr);
 assert.ok(result.stdout.includes("Usage: awk"));
 assert.equal(result.stderr, "");
});

for (const [separator, input, expected] of [
  ["::", "a::b::c", "1 [a]\n2 [b]\n3 [c]\n"],
  ["[,:]", "a,b:c", "1 [a]\n2 [b]\n3 [c]\n"],
  [":+", "::a:::b::", "1 []\n2 [a]\n3 [b]\n"],
  ["x*", "abxxcd", "1 [ab]\n2 [cd]\n"],
  ["a|ab", "leftabright", "1 [left]\n2 [right]\n"],
  ["^ab", "ababab", "1 []\n2 [abab]\n"],
  ["END$", "aENDbEND", "1 [aENDb]\n"],
  ["::", "", ""],
] as const) test(`awk regex RS ${separator} works for stdin, chunks, and memory files`, async () => {
  const program = `BEGIN { RS="${separator}" } { print NR,"[" $0 "]" }`;
  for (const source of [input, {
    async *[Symbol.asyncIterator]() {
      for (const byte of new TextEncoder().encode(input)) yield Uint8Array.of(byte);
    },
  }]) {
    const result = await run(createAwkCommand(), [program], source);
    assert.equal(result.exitCode, 0, result.stderr);
    assert.equal(result.stdout, expected);
  }
  assert.equal(await runMemoryAwk([program, "/records"], { "/records": input }), expected);
});

for (const [separator, chunks, terminator] of [
  ["::", ["first:", ":"], "::"],
  ["[,:]+", ["first,", ":next"], ",:"],
  ["a|ab", ["firsta", "bnext"], "ab"],
  ["\\n", ["first\n"], "\n"],
] as const) test(`awk RS=${separator} exits without draining the producer`, async () => {
  let closed = false;
  const result = await run(createAwkCommand(), [
    `BEGIN { RS="${separator}" } { printf "[%s][%s]", $0, RT; exit 7 }`,
  ], {
    async *[Symbol.asyncIterator]() {
      try {
        for (const chunk of chunks) yield new TextEncoder().encode(chunk);
        throw new Error("producer read past completed record");
      } finally { closed = true; }
    },
  });
  assert.deepEqual(result, { exitCode: 7, stdout: `[first][${terminator}]`, stderr: "" });
  assert.equal(closed, true);
});

test("awk can change RS after regex records and use regex RS with getline", async () => {
  const result = await run(createAwkCommand(), [
    'BEGIN { RS="::"; getline x; print x; RS="," } { print $0 }',
  ], "a::b,c");
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "a\nb\nc\n");
});

for (const limits of [{ maxBufferBytes: 4 }, { maxRetainedBytes: 4 }]) {
  test(`awk regex RS enforces ${Object.keys(limits)[0]}`, async () => {
    const result = await run(createAwkCommand(limits), ['BEGIN { RS="::" } { print }'], "a::b::c");
    assert.equal(result.exitCode, 2);
    assert.ok(result.stderr.includes("limit exceeded"), result.stderr);
  });
}

test("awk regex start anchors do not restart after changing RS", async () => {
  const result = await run(createAwkCommand(), ['NR==1 { RS="^ab" } { print "[" $0 "]" }'], {
    async *[Symbol.asyncIterator]() {
      yield new TextEncoder().encode("first\n");
      yield new TextEncoder().encode("ab");
      yield new TextEncoder().encode("ab");
    },
  });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout, "[first]\n[abab]\n");
});

for (const name of ["and", "or", "xor", "compl", "lshift", "rshift"]) {
  for (const value of ["-1", "+inf", "-inf", "+nan", "-nan"]) {
    test(`bitwise ${name} rejects ${value} and retains output`, async () => {
      const args = `strtonum("${value}")${name === "compl" ? "" : ",1"}`;
      const result = await run(createAwkCommand(), [`BEGIN{print "before"; print ${name}(${args})}`]);
      assert.deepEqual(result, {exitCode: 2, stdout: "before\n", stderr: `awk: invalid argument in '${name}'\n`});
    });
  }
}

for (const format of ["%1$1000000a", "%1$.1000000A", "%1$.*2$a"]) {
  test(`GNU numeric formats retain buffer limits: ${format}`, async () => {
    const result = await run(createAwkCommand({maxBufferBytes: 128}), [`BEGIN { printf "${format}", 1.5, 1000000 }`]);
    assert.equal(result.exitCode, 2);
    assert.equal(result.stdout, "");
    assert.match(result.stderr, /text buffer limit exceeded/);
  });
}
