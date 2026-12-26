import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import { createBytePipe, createCommandArguments, type CommandContext } from "safe-bash-contracts";
import { createBcCommand } from "./index.js";

async function evaluate(
  program: string,
  options: Parameters<typeof createBcCommand>[0] = {},
  args: string[] = [],
  context: Partial<CommandContext> = {},
) {
  const stdin = createBytePipe(), stdout = createBytePipe(), stderr = createBytePipe();
  await stdin.writable.write(new TextEncoder().encode(program));
  await stdin.close();
  const result = await createBcCommand(options).execute({
    command: "bc", args: createCommandArguments(args).args, cwd: "/", env: {},
    fs: createMemoryFuseFileSystem(), stdin: stdin.readable,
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

// Recorded GNU bc 1.07.1 output/status; runtime diagnostics name the function
// without inventing a GNU bytecode address for this AST interpreter.
for (const [program, stdout, stderr] of [
  ["1\n@\n2\n", "1\n2\n", "(standard_in) 2: illegal character: @\n"],
  ["x=7\nx=9; @; 99\nx\n", "7\n", "(standard_in) 2: illegal character: @\n"],
  ["1\n@@\n2\n", "1\n2\n", "(standard_in) 2: illegal character: @\n(standard_in) 2: illegal character: @\n"],
  ["x=7\n{\n@\nx=9\n}\nx\n", "7\n", "(standard_in) 3: illegal character: @\n"],
  ["1\nmissing(0); 99\n2\n", "1\n2\n", "bc: Runtime error (func=(main)): Function missing not defined.\n"],
  ["x=7\nx=8; missing(); x=9\nx\n", "8\n", "bc: Runtime error (func=(main)): Function missing not defined.\n"],
  ["1; 1/0; 99\n2\n", "1\n2\n", "bc: Runtime error (func=(main)): Divide by zero\n"],
  ["define f() { return 1/0; }\ndefine g() { return f(); }\ng()\n2\n", "2\n", "bc: Runtime error (func=f): Divide by zero\n"],
  ["x=7\ndefine f(x) { missing(); }\nf(2); x=9\nx\n", "7\n", "bc: Runtime error (func=f): Function missing not defined.\n"],
  ["1\n2+*3\n4\n", "1\n4\n", "(standard_in) 2: syntax error\n"],
  ['1\n"@"\n2\n', "1\n@2\n", ""],
] as const) {
  test(`bc recovers at the next input line: ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr });
  });
}

// GNU bc 1.07.1 records "4\n", status 0 and "Parameter number mismatch"
// for the original extra-argument case; retain this interpreter's diagnostic.
for (const [program, stdout, functionName] of [
  ["define f(x){return(x)}\nf(1,2);9\n4\n", "4\n", "(main)"],
  ["define f(x){return(x)}\n1;f();9\nf(3);4\n", "1\n3\n4\n", "(main)"],
  ["define f(a[]) { return 0; }; f();9\n4\n", "4\n", "(main)"],
  ["define f(a[]) { return 0; }; f(x[], y[]);9\n4\n", "4\n", "(main)"],
  ["x=7\ndefine f(x){if(x) return f(x-1); return f();}\nf(2);x=9\nx\ndefine f(x){return(x)}\nf(3)\n", "7\n3\n", "f"],
] as const) {
  test(`bc recovers from user-function argument count errors: ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program), {
      exitCode: 0, stdout,
      stderr: `bc: Runtime error (func=${functionName}): Function f argument count mismatch.\n`,
    });
  });
}

test("bc retains matching-arity calls and recursion", async () => {
  assert.deepEqual(await evaluate("define f(x){if(x==0) return 0; return 1+f(x-1);}\nf(3);9\n4\n"), {
    exitCode: 0, stdout: "3\n9\n4\n", stderr: "",
  });
});

// Recorded GNU bc 1.07.1 stdout/status. Diagnostic wording and bytecode
// addresses differ; the mismatch must report a runtime error and resume input.
for (const [program, stdout, functionName] of [
  ["define f(x) { return x; }\na[0]=6\nf(a[]);9\n4\n", "4\n", "(main)"],
  ["define f(x[]) { return x[0]; }\nf(2);9\n4\n", "4\n", "(main)"],
  ["define f(*x[]) { x[0]=7; return x[0]; }\nf(2);9\n4\n", "4\n", "(main)"],
  ["x=7; a[0]=3\ndefine f(x[]) { return x[0]; }\ndefine g(x) { auto a[]; a[0]=8; y=5; print x; return f(2); }\ndefine h(x) { return g(x+1); }\nz=1; h(2); z=9\nx; a[0]; y; z; f(a[]); 4\n", "37\n3\n5\n1\n3\n4\n", "g"],
  ["define f(x) { x+=1; return x; }\nx=2\nf(x);x;9\n4\n", "3\n2\n9\n4\n", undefined],
  ["define f(x[]) { x[0]+=1; return x[0]; }\na[0]=2\nf(a[]);a[0];9\n4\n", "3\n2\n9\n4\n", undefined],
  ["define f(*x[]) { x[0]+=1; return x[0]; }\na[0]=2\nf(a[]);a[0];9\n4\n", "3\n3\n9\n4\n", undefined],
] as const) {
  for (const chunkSize of [1, program.length]) {
    test(`bc recovers from argument type errors and retains matching calls (${chunkSize}-byte chunks): ${JSON.stringify(program)}`, async () => {
      const stdin = (async function* () {
        const bytes = Buffer.from(program);
        for (let offset = 0; offset < bytes.length; offset += chunkSize) yield bytes.subarray(offset, offset + chunkSize);
      })();
      assert.deepEqual(await evaluate("", {}, [], { stdin }), {
        exitCode: 0, stdout,
        stderr: functionName === undefined ? "" : `bc: Runtime error (func=${functionName}): Function f argument type mismatch.\n`,
      });
    });
  }
}

test("bc keeps resource errors fatal after an argument type error", async () => {
  assert.deepEqual(await evaluate("define f(x[]) { return x[0]; }\nf(2);9\n2^5\n4\n", { maxExponent: 4 }), {
    exitCode: 1, stdout: "",
    stderr: "bc: Runtime error (func=(main)): Function f argument type mismatch.\nbc: exponent exceeds maximum limit (4)\n",
  });
});

test("bc propagates cancellation while reporting an argument type error", async () => {
  const controller = new AbortController();
  const reason = new Error("type error cancelled");
  await assert.rejects(evaluate("define f(x[]) { return x[0]; }\nf(2);9\n4\n", {}, [], {
    signal: controller.signal,
    stderr: { async write() { controller.abort(reason); } },
    stdout: { async write() { assert.fail("must not write after cancellation"); } },
  }), error => error === reason);
});

// Recorded GNU bc 1.07.1 zero-divisor cases, retaining division controls.
for (const [operator, message] of [["%", "Modulo by zero"], ["/", "Divide by zero"]] as const) {
  for (const assignment of ["", "="]) {
    for (const divisor of ["0", "(3-3)", "0.000"]) {
      test(`bc recovers from ${operator}${assignment}${divisor} with the correct reason`, async () => {
        assert.deepEqual(await evaluate(`x=2\nx${operator}${assignment}${divisor};9\n7\n`), {
          exitCode: 0, stdout: "7\n", stderr: `bc: Runtime error (func=(main)): ${message}\n`,
        });
      });
    }
  }
  test(`bc identifies the function failing on ${operator} by zero`, async () => {
    assert.deepEqual(await evaluate(`define f(a){return 3${operator}a;}\nf(0)\n7\n`), {
      exitCode: 0, stdout: "7\n", stderr: `bc: Runtime error (func=f): ${message}\n`,
    });
  });
}

test("bc diagnostics identify each file and reset line numbers for stdin", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/first.bc", new TextEncoder().encode("1\n@\n2\n"));
  await writeFuseFile(fs, "/second.bc", new TextEncoder().encode("3+*4\n5\n"));
  assert.deepEqual(await evaluate("@\n6\n", {}, ["first.bc", "/second.bc"], { fs }), {
    exitCode: 0, stdout: "1\n2\n5\n6\n",
    stderr: "first.bc 2: illegal character: @\n/second.bc 1: syntax error\n(standard_in) 1: illegal character: @\n",
  });
});

test("bc resource errors still stop subsequent lines after recovery", async () => {
  const result = await evaluate("1\n@\n2^5\n99\n", { maxExponent: 4 });
  assert.deepEqual(result, {
    exitCode: 1, stdout: "1\n",
    stderr: "(standard_in) 2: illegal character: @\nbc: exponent exceeds maximum limit (4)\n",
  });
});

test("bc continues after an unavailable scalar function receives an array", async () => {
  const result = await evaluate("sqrt(x[])\n2\n");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "2\n");
  assert.notEqual(result.stderr, "");
});

for (const tail of ["/* unfinished", '"unfinished']) {
  test(`bc retains completed output before an unterminated token: ${tail}`, async () => {
    const result = await evaluate(`1\n${tail}`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "1\n");
    assert.notEqual(result.stderr, "");
  });
}

// GNU bc 1.07.1 recordings, with the package's address-free diagnostics.
for (const [program, stdout, message, functionName = "(main)"] of [
  ["a[-1]=8; a[-1]\n2\n", "2\n", "Array a subscript out of bounds."],
  ["a[0]=7\na[-.5]=8\na[0]\n", "7\n", "Array a subscript out of bounds."],
  ["a[0]=7\na[.9]; 99\na[0]\n", "7\n", "Array a subscript out of bounds."],
  ["x=0\na[-1]=(x=9)\nx\n", "9\n", "Array a subscript out of bounds."],
  ["x=0\na[-1]+=(x=9)\nx\n", "0\n", "Array a subscript out of bounds."],
  ["x=-1\na[x++]=8\nx\n", "0\n", "Array a subscript out of bounds."],
  ["a[-1]++\n2\n", "2\n", "Array a subscript out of bounds."],
  ["++a[-1]\n2\n", "2\n", "Array a subscript out of bounds."],
  ["a[-1]=(1/0)\n2\n", "2\n", "Divide by zero"],
  ["define f() { auto a[]; return a[-1]; }\nf(); 99\n2\n", "2\n", "Array a subscript out of bounds.", "f"],
] as const) {
  test(`bc recovers from invalid array subscripts: ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program), {
      exitCode: 0, stdout, stderr: `bc: Runtime error (func=${functionName}): ${message}\n`,
    });
  });
}

for (const [program, stdout, message, functionName = "(main)"] of [
  ["scale=3; scale=-1; scale; 1/2\n4\n", "0\n0\n4\n", "negative scale, set to 0"],
  ["scale=-.5; scale; 4\n", "0\n4\n", "negative scale, set to 0"],
  ["(scale=-1); scale\n", "-1\n0\n", "negative scale, set to 0"],
  ["(ibase=1); ibase; 10\n", "1\n2\n2\n", "ibase too small, set to 2"],
  ["ibase=-1; ibase; 10\n", "2\n2\n", "negative ibase, set to 2"],
  ["ibase=37; ibase; 10\n", "36\n36\n", "ibase too large, set to 36"],
  ["(obase=1); obase; 10\n", "1\n10\n1010\n", "obase too small, set to 2"],
  ["obase=-1; obase; 10\n", "10\n1010\n", "negative obase, set to 2"],
  ["scale=0; --scale; scale++; scale\n", "0\n0\n1\n", "scale can not be negative in -- "],
  ["ibase=2; --ibase; ibase\n", "2\n2\n", "ibase too small in --"],
  ["obase=2; --obase; obase\n", "10\n10\n", "obase too small in --"],
  ["ibase=36; ibase++; ibase\n", "36\n36\n", "ibase too big in ++"],
  ["define f() { scale=-1; return 3; }\nf(); 4\n", "3\n4\n", "negative scale, set to 0", "f"],
] as const) {
  test(`bc warns and continues invalid special-variable assignments: ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program), {
      exitCode: 0, stdout, stderr: `bc: Runtime warning (func=${functionName}): ${message}\n`,
    });
  });
}

test("bc retains valid array indices and assignment values", async () => {
  assert.deepEqual(await evaluate("a[-0.0]=7; a[1.9]=8; a[0]; a[1]; a[2]\na[0]+=(a[0]=8); a[0]\n(scale=2.5); scale\n"), {
    exitCode: 0, stdout: "7\n8\n0\n15\n2.5\n2\n", stderr: "",
  });
});

test("bc clamps input base to the standard-mode ceiling", async () => {
  assert.deepEqual(await evaluate("ibase=37; ibase; 10\n", {}, ["-s"]), {
    exitCode: 0, stdout: "16\n16\n", stderr: "bc: Runtime warning (func=(main)): ibase too large, set to 16\n",
  });
});

test("bc accepts input digits through base 36", async () => {
  assert.deepEqual(await evaluate("ibase=17; G; Z; 10\nibase=ZZ; ibase; ZZ\n"), {
    exitCode: 0, stdout: "16\n35\n17\n36\n1295\n",
    stderr: "bc: Runtime warning (func=(main)): ibase too large, set to 36\n",
  });
});

for (const [program, options, message] of [
  ["scale=3; 99\n2\n", { maxScale: 2 }, "scale (3) out of bounds [0, 2]"],
  ["obase=11; 99\n2\n", { maxObase: 10 }, "obase (11) out of bounds [2, 10]"],
] as const) {
  test(`bc keeps configured resource violations fatal: ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program, options), { exitCode: 1, stdout: "", stderr: `bc: ${message}\n` });
  });
}

test("bc rejects extended input digits in standard mode", async () => {
  assert.deepEqual(await evaluate("G\n2\n", {}, ["-s"]), {
    exitCode: 0, stdout: "2\n", stderr: "(standard_in) 1: Error in numeric constant\n",
  });
});

test("bc propagates cancellation during a runtime warning", async () => {
  const controller = new AbortController();
  const reason = new Error("warning cancelled");
  await assert.rejects(evaluate("scale=-1; 99\n", {}, [], {
    signal: controller.signal,
    stderr: { async write() { controller.abort(reason); } },
    stdout: { async write() { assert.fail("must not write after cancellation"); } },
  }), error => error === reason);
});

// GNU bc control flow belongs to the lexical loop/function, including dead code.
for (const statement of ["break", "continue", "return", "return 7", "if(0) break", "while(0) return 7"]) {
  test(`bc rejects out-of-scope control flow and resumes the next line: ${statement}`, async () => {
    assert.deepEqual(await evaluate(`${statement}\n2`), {
      exitCode: 0, stdout: "2\n", stderr: "(standard_in) 1: syntax error\n",
    });
  });
}

for (const statement of ["break", "continue"]) {
  test(`bc rejects a function's ${statement} without changing its caller loop`, async () => {
    assert.deepEqual(await evaluate(`define f(){return 3;}\ndefine f(){${statement};}\nfor(i=0;i<2;i++){f();print 9;}\n7`), {
      exitCode: 0, stdout: "3\n93\n97\n", stderr: "(standard_in) 2: syntax error\n",
    });
  });
  test(`bc does not inherit loop scope through a function definition: ${statement}`, async () => {
    assert.deepEqual(await evaluate(`while(0){define f(){${statement};}}\n2`), {
      exitCode: 0, stdout: "2\n", stderr: "(standard_in) 1: syntax error\n",
    });
  });
}

for (const [program, stdout] of [
  ["for(i=0;i<3;i++){if(i==1) continue; while(1){print i; break;}; print 9;}\n7", "09297\n"],
  ["define f(){auto i; for(i=0;i<3;i++){if(i<2) continue; break;}; return i;}\nfor(j=0;j<2;j++){f();print 9;}\n7", "2\n92\n97\n"],
  ["define f(){while(1){return 7;}}\nf()", "7\n"],
  ["define f(){return;}\nf()\ndefine void g(){return;}\ng()", "0\n"],
] as const) {
  test(`bc retains valid nested loop and function control flow: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const [program, line] of [
  ["while(0){1+*2;}\nbreak\n2", 1],
  ["for(i=0;i<1;i++){1+*2;}\ncontinue\n2", 1],
  ["define f(){1+*2;}\nreturn 7\n2", 1],
  ["define f(){\nwhile(0){break;}\ncontinue;\n}\nreturn 7\n2", 3],
] as const) {
  test(`bc restores control-flow scope after syntax recovery: ${program}`, async () => {
    const nextLine = program.split("\n").length - 1;
    assert.deepEqual(await evaluate(program), {
      exitCode: 0, stdout: "2\n",
      stderr: `(standard_in) ${line}: syntax error\n(standard_in) ${nextLine}: syntax error\n`,
    });
  });
}

for (const [program, options, message] of [
  ["while(1){continue;}\n2", { maxSteps: 20 }, "bc execution exceeded maximum step limit (20)"],
  ["define f(){return f();}\nf()\n2", { maxRecursionDepth: 4 }, "bc function recursion depth exceeded (4)"],
] as const) {
  test(`bc preserves resource limits for scoped control flow: ${program}`, async () => {
    assert.deepEqual(await evaluate(program, options), {
      exitCode: 1, stdout: "", stderr: `bc: ${message}\n`,
    });
  });
}
