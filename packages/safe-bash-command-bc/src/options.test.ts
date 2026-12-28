import assert from "node:assert/strict";
import test from "node:test";
import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

async function evaluate(program: string, args: string[] = [], context: Partial<CommandContext> = {}, options: Parameters<typeof createBcCommand>[0] = {}) {
  const stdout = createBytePipe(), stderr = createBytePipe();
  const result = await createBcCommand(options).execute({
    command: "bc", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: (async function* () { yield new TextEncoder().encode(program); })(),
    stdout: stdout.writable, stderr: stderr.writable, signal: new AbortController().signal,
    ...context,
  });
  await stdout.close();
  await stderr.close();
  const read = async (source: AsyncIterable<Uint8Array>) => {
    const chunks: Uint8Array[] = [];
    for await (const chunk of source) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  };
  return { exitCode: result.exitCode, stdout: await read(stdout.readable), stderr: await read(stderr.readable) };
}

// Compact GNU bc 1.07.1 reference cases. Native bc is never invoked by tests.
for (const [program, output, diagnostic] of [
  ["a=1;foo=2\na\n", "1\n", "multiple letter name - foo"],
  ["a=1;constructor=2\na\n", "1\n", "multiple letter name - constructor"],
  ["print 3\n2+2\n", "34\n", "print statement"],
  ["1&&0\n2+2\n", "0\n4\n", "&& operator"],
  ["if(1) 2 else 3\n", "2\n", "else clause in if statement"],
  ["last\n", "0\n", "Last variable"],
] as const) {
  test(`bc warns about extensions and rejects their entire execution block: ${diagnostic}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout: output, stderr: "" });
    assert.deepEqual(await evaluate(program, ["-w"]), {
      exitCode: 0, stdout: output, stderr: `(standard_in) 1: (Warning) ${diagnostic}\n`,
    });
    const standard = await evaluate(program, ["-s"]);
    assert.deepEqual(standard, {
      exitCode: 0, stdout: diagnostic.startsWith("multiple") ? "0\n" : program.includes("2+2") ? "4\n" : "",
      stderr: `(standard_in) 1: Error: ${diagnostic}\n`,
    });
  });
}

// GNU bc 1.07.1 output and diagnostic text, with one warning per constant
// rather than GNU's repeated warning for each nonstandard digit.
for (const [program, output, lines] of [
  ["G\n4\n", "16\n4\n", [1]],
  ["1G\n4\n", "19\n4\n", [1]],
  ["G.G\n4\n", "9.9\n4\n", [1]],
  ["GZ\nZ\n4\n", "99\n35\n4\n", [1, 2]],
  ["if(0) G\n4\n", "4\n", [1]],
  ["define f() {\nreturn(G)\n}\n4\n", "4\n", [2]],
  ["define f() {\nreturn(G)\n}\nf()\nf()\n4\n", "16\n16\n4\n", [2]],
] as const) {
  test(`bc warns once per nonstandard numeric constant at parse time: ${JSON.stringify(program)}`, async () => {
    for (const args of [[], ["-w"], ["--warn"]]) {
      for (const chunkSize of [1, program.length]) {
        const stdin = (async function* () {
          for (let i = 0; i < program.length; i += chunkSize) {
            yield new TextEncoder().encode(program.slice(i, i + chunkSize));
          }
        })();
        assert.deepEqual(await evaluate(program, args, { stdin }), {
          exitCode: 0, stdout: output,
          stderr: args.length ? lines.map(line => `(standard_in) ${line}: (Warning) Non-standard base in numeric constant\n`).join("") : "",
        });
      }
    }
  });
}

test("bc standard mode still rejects nonstandard numeric constants when warnings are enabled", async () => {
  for (const args of [["-s"], ["-sw"], ["--standard", "--warn"]]) {
    assert.deepEqual(await evaluate("G\n4\n", args), {
      exitCode: 0, stdout: "4\n", stderr: "(standard_in) 1: Error in numeric constant\n",
    });
  }
});

test("bc numeric warnings ignore standard digits, strings and comments", async () => {
  for (const args of [[], ["-w"], ["--warn"], ["-s"], ["-sw"]]) {
    assert.deepEqual(await evaluate('A\nF\n1.25\n"GZ"\n/* GZ */\n4\n', args), {
      exitCode: 0, stdout: "10\n15\n1.25\nGZ4\n", stderr: "",
    });
  }
});

test("bc long options, combined flags and POSIXLY_CORRECT select standard mode over warnings", async () => {
  for (const [args, env] of [
    [["--standard"], {}], [["-ws"], {}], [["--warn"], { POSIXLY_CORRECT: "" }],
    [[], { BC_ENV_ARGS: "-s -w" }],
  ] as const) {
    assert.deepEqual(await evaluate("print 3\n2+2\n", [...args], { env }), {
      exitCode: 0, stdout: "4\n", stderr: "(standard_in) 1: Error: print statement\n",
    });
  }
  assert.deepEqual(await evaluate("print 3\n", ["--warn"]), {
    exitCode: 0, stdout: "3", stderr: "(standard_in) 1: (Warning) print statement\n",
  });
});

test("bc standard mode accepts ordinary POSIX functions, comparisons, comments and arithmetic", async () => {
  const program = "/* comment */\ndefine f(a) {\nreturn(a+1)\n}\nfor(i=0;i<2;i++) f(i)\nscale=2;1/4\n";
  assert.deepEqual(await evaluate(program, ["-s"]), { exitCode: 0, stdout: "1\n2\n.25\n", stderr: "" });
});

test("bc reads environment options and virtual files before argument files without modifying them", async () => {
  const fs = createMemoryFuseFileSystem();
  const source = new TextEncoder().encode("a=2\nscale\n");
  await writeFuseFile(fs, "/init.bc", source);
  await writeFuseFile(fs, "/main.bc", new TextEncoder().encode("a+=3\na\n"));
  assert.deepEqual(await evaluate("a+1\n", ["/main.bc"], { fs, env: { BC_ENV_ARGS: " -l  /init.bc " } }), {
    exitCode: 0, stdout: "20\n5\n6\n", stderr: "",
  });
  assert.deepEqual(await readFuseFile(fs, "/init.bc"), source);
  assert.deepEqual(await evaluate("scale\n"), { exitCode: 0, stdout: "0\n", stderr: "" });
});

// Recorded GNU bc 1.07.1 results for long-option prefixes and full spellings.
for (const [args, output] of [
  [["--m"], ".50000000000000000000\n"],
  [["--math"], ".50000000000000000000\n"],
  [["--mathl"], ".50000000000000000000\n"],
  [["--mathlib"], ".50000000000000000000\n"],
  [["--s"], "0\n"], [["--stand"], "0\n"], [["--standard"], "0\n"],
  [["--w"], "0\n"], [["--war"], "0\n"], [["--warn"], "0\n"],
  [["--q"], "0\n"], [["--qui"], "0\n"], [["--quiet"], "0\n"],
  [["--qui", "--i"], "0\n"], [["--quiet", "--interactive"], "0\n"],
] as const) {
  test(`bc accepts unique long-option prefixes: ${args.join(" ")}`, async () => {
    assert.deepEqual(await evaluate("1/2\n", [...args]), { exitCode: 0, stdout: output, stderr: "" });
  });
}

test("bc abbreviated standard and warning options retain extension diagnostics", async () => {
  assert.deepEqual(await evaluate("print 3\n2+2\n", ["--stand"]), {
    exitCode: 0, stdout: "4\n", stderr: "(standard_in) 1: Error: print statement\n",
  });
  assert.deepEqual(await evaluate("print 3\n2+2\n", ["--war"]), {
    exitCode: 0, stdout: "34\n", stderr: "(standard_in) 1: (Warning) print statement\n",
  });
});

test("bc accepts prefixes in environment arguments and keeps option terminators", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/--math", new TextEncoder().encode("scale\n"));
  assert.deepEqual(await evaluate("1/2\n", ["--", "--math"], { fs, env: { BC_ENV_ARGS: "--math --" } }), {
    exitCode: 0, stdout: "20\n.50000000000000000000\n", stderr: "",
  });
});

test("bc retains expression arguments when expanding long-option prefixes", async () => {
  for (const args of [["--e", "1+2"], ["--expr=1+2"], ["--expression=1+2"]]) {
    assert.deepEqual(await evaluate("4\n", args), { exitCode: 0, stdout: "3\n", stderr: "" });
  }
});

test("bc rejects unknown long options and extra characters after known names", async () => {
  for (const arg of ["--unknown", "--mathlibs", "--helpx", "--=1", "--math=1"]) {
    assert.deepEqual(await evaluate("1/2\n", [arg]), {
      exitCode: 2, stdout: "", stderr: "bc: invalid option -- '-'\n",
    });
  }
});

for (const args of [["-h"], ["--h"], ["--hel"], ["--help"], ["-v"], ["--v"], ["--vers"], ["--version"]]) {
  test(`bc ${args[0]} exits before reading input or files`, async () => {
    const stdin = (async function* () { assert.fail("informational options must not read stdin"); yield new Uint8Array(); })();
    const result = await evaluate("", [...args, "/missing"], { stdin });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, args[0]!.includes("h") ? /Usage: bc/ : /bc \(Safe Bash\) \d/);
  });
}

test("bc limits and warranty are compile-time output, including unreachable statements", async () => {
  const result = await evaluate("if(0) limits\nif(0) warranty\n2+2\n", ["-s"], {}, { maxScale: 42, maxObase: 100 });
  assert.equal(result.exitCode, 0);
  assert.equal(result.stderr, "");
  assert.match(result.stdout, /BC_BASE_MAX\s+= 100\n/);
  assert.match(result.stdout, /BC_SCALE_MAX\s+= 42\n/);
  assert.match(result.stdout, /WITHOUT WARRANTY/);
  assert.ok(result.stdout.endsWith("4\n"));
});

test("bc information and environment arguments preserve resource limits", async () => {
  for (const [program, args] of [["limits\n", []], ["warranty\n", []], ["", ["--help"]], ["", ["--version"]]] as const) {
    const result = await evaluate(program, [...args], {}, { maxOutputBytes: 1 });
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "bc: output exceeds maximum size (1 bytes)\n");
  }
  assert.equal((await evaluate("", [], { env: { BC_ENV_ARGS: "-e12345" } }, { maxInputBytes: 4 })).exitCode, 1);
});

for (const [program, diagnostic] of [
  [".\n", "Last variable"], ["!1\n", "! operator"], ["1||0\n", "|| operator"],
  ["1<2\n", "comparison in expression"], ["for(;;) break\n", "Missing expression in for statement"],
  ["if(0) read()\n", "read function"], ["if(0) halt\n", "Halt statement"],
  ["for(i=0;i<1;i++) continue\n", "Continue statement"],
  ["define f() { return(1); }\n", "End of line required"],
  ["define f()\n{\nreturn(1)\n}\n", "End of line not allowed"],
  ["define f() {\nreturn 1\n}\n", "return expression requires parenthesis"],
  ["define void f() {\nreturn\n}\n", "void functions"],
  ["define f(*a[]) {\nreturn(0)\n}\n", "Call by variable arrays"],
] as const) {
  test(`bc checks extensions in their grammar context: ${diagnostic}`, async () => {
    for (const flag of ["-s", "-w"]) {
      const result = await evaluate(program + "2+2\n", [flag]);
      assert.equal(result.exitCode, 0);
      assert.ok(result.stdout.endsWith("4\n"));
      assert.ok(result.stderr.includes(`${flag === "-s" ? "Error:" : "(Warning)"} ${diagnostic}\n`));
    }
  });
}

test("bc comments leave conditional bodies intact and strings are not checked as syntax", async () => {
  for (const flag of [[], ["-w"]]) {
    assert.deepEqual(await evaluate("if(0) #comment\n3\n2+2\n", flag), { exitCode: 0, stdout: "4\n", stderr: "" });
  }
  assert.deepEqual(await evaluate('"print longname && #"\n', ["-s"]), { exitCode: 0, stdout: "print longname && #", stderr: "" });
  const result = await evaluate("a=1 #comment\na\n", ["-s"]);
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "0\n");
  assert.ok(result.stderr.includes("#"));
});

test("bc resets option termination between environment arguments and argv", async () => {
  assert.deepEqual(await evaluate("scale\n", ["-l"], { env: { BC_ENV_ARGS: "--" } }), {
    exitCode: 0, stdout: "20\n", stderr: "",
  });
});

// Recorded with GNU bc 1.07.1, LC_ALL=C; all files here use the virtual filesystem.
for (const name of ["-l", "--help", "--version", "--unknown", "--"]) {
  test(`bc POSIXLY_CORRECT reads ${name} as a file after the first operand`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/p", new TextEncoder().encode("1\n"));
    await writeFuseFile(fs, "/" + name, new TextEncoder().encode("2\n"));
    for (const POSIXLY_CORRECT of ["1", ""]) {
      assert.deepEqual(await evaluate("3\nscale\n", ["p", name], { fs, env: { POSIXLY_CORRECT } }), {
        exitCode: 0, stdout: "1\n2\n3\n0\n", stderr: "",
      });
    }
  });
}

for (const name of ["-l", "--help", "--version"]) {
  test(`bc POSIXLY_CORRECT reports missing file ${name} after prior output`, async () => {
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/p", new TextEncoder().encode("1\n"));
    assert.deepEqual(await evaluate("3\n", ["p", name], { fs, env: { POSIXLY_CORRECT: "1" } }), {
      // Keep Safe Bash's filesystem diagnostic; GNU reports the same failure and prior output.
      exitCode: 1, stdout: "1\n", stderr: `bc: ENOENT: no such file or directory, lookup '/${name}'\n`,
    });
  });
}

test("bc preserves option permutation unless POSIXLY_CORRECT is set", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/p", new TextEncoder().encode("1\n"));
  await writeFuseFile(fs, "/-l", new TextEncoder().encode("2\n"));
  for (const args of [["p", "-l"], ["-s", "p", "-l"], ["--standard", "p", "-l"]]) {
    assert.deepEqual(await evaluate("3\nscale\n", args, { fs }), {
      exitCode: 0, stdout: "1\n3\n20\n", stderr: "",
    });
  }
  for (const option of ["--help", "--version"]) {
    const result = await evaluate("3\n", ["p", option], { fs });
    assert.equal(result.exitCode, 0);
    assert.equal(result.stderr, "");
    assert.match(result.stdout, option === "--help" ? /^Usage: bc/ : /^bc \(Safe Bash\)/);
  }
});

for (const [args, env, output] of [
  [["-l", "p"], { POSIXLY_CORRECT: "1" }, "1\n3\n20\n"],
  [["--", "p", "-l"], {}, "1\n2\n3\n0\n"],
  [["--", "p", "-l"], { POSIXLY_CORRECT: "1" }, "1\n2\n3\n0\n"],
  [["-l"], { POSIXLY_CORRECT: "1", BC_ENV_ARGS: "p -l" }, "1\n2\n3\n20\n"],
  [["p", "-l"], { POSIXLY_CORRECT: "1", BC_ENV_ARGS: "-l" }, "1\n2\n3\n20\n"],
  [["-l"], { POSIXLY_CORRECT: "1", BC_ENV_ARGS: "-- p" }, "1\n3\n20\n"],
  [[], { BC_ENV_ARGS: "p -l" }, "1\n3\n20\n"],
] as const) {
  test(`bc option ordering controls: ${JSON.stringify({ args, env })}`, async () => {
    const fs = createMemoryFuseFileSystem();
    for (const [name, program] of [["p", "1\n"], ["-l", "2\n"]]) {
      await writeFuseFile(fs, "/" + name, new TextEncoder().encode(program));
    }
    assert.deepEqual(await evaluate("3\nscale\n", [...args], { fs, env }), {
      exitCode: 0, stdout: output, stderr: "",
    });
  });
}
