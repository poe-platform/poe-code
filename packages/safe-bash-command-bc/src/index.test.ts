import { writeFuseFile } from "@poe-code/safe-fs/runtime-core";
import assert from "node:assert/strict";
import test from "node:test";
import type { CommandContext } from "safe-bash-contracts";
import { registerYieldCheckpoint } from "safe-bash-contracts/yield";
import { createBcCommand, settings } from "./index.js";

test("bc command definition exports standard contract", () => {
  const def = createBcCommand();
  assert.equal(def.name, "bc");
  assert.equal(typeof def.execute, "function");
});

for (const timersOnly of [false, true]) {
  test(`bc checks cooperative budgets every 4096 steps (timers only: ${timersOnly})`, async (t) => {
    if (timersOnly) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, "setImmediate")!;
      Object.defineProperty(globalThis, "setImmediate", { value: undefined });
      t.after(() => Object.defineProperty(globalThis, "setImmediate", descriptor));
    }
    for (const maxSteps of [4095, 4096, 8191, 8192]) {
      const signal = new AbortController().signal;
      let checkpoints = 0;
      registerYieldCheckpoint(signal, () => { checkpoints++; });
      assert.deepEqual(await evaluate("while (1) { x+=1 }\n", { maxSteps }, [], { signal }), {
        exitCode: 1, stdout: "", stderr: `bc: bc execution exceeded maximum step limit (${maxSteps})\n`,
      });
      assert.equal(checkpoints, Math.floor(maxSteps / 4096));
    }
    const signal = new AbortController().signal;
    const failure = Object.assign(new Error("owning work budget exhausted"), { name: "BudgetExceededError" });
    registerYieldCheckpoint(signal, () => { throw failure; });
    const write = async () => { assert.fail("exhausted computation must not write"); };
    await assert.rejects(evaluate("while (1) { x+=1 }\n", { maxSteps: 8192 }, [], {
      signal, stdout: { write }, stderr: { write },
    }), error => error === failure);
  });

  test(`bc permits timer cancellation during computation (timers only: ${timersOnly})`, async (t) => {
    if (timersOnly) {
      const descriptor = Object.getOwnPropertyDescriptor(globalThis, "setImmediate")!;
      Object.defineProperty(globalThis, "setImmediate", { value: undefined });
      t.after(() => Object.defineProperty(globalThis, "setImmediate", descriptor));
    }
    const controller = new AbortController();
    const reason = new Error("timer cancelled computation");
    const timer = setTimeout(() => controller.abort(reason), 0);
    t.after(() => clearTimeout(timer));
    const write = async () => { assert.fail("cancelled computation must not write"); };
    await assert.rejects(evaluate("while (1) { x+=1 }\n", { maxSteps: 1000000 }, [], {
      signal: controller.signal, stdout: { write }, stderr: { write },
    }), error => error === reason);
  });
}

test("bc resource quotas are optional with equivalent flat and nested options", () => {
  const defaults = settings();
  for (const key of Object.keys(defaults) as (keyof typeof defaults)[]) {
    assert.equal(defaults[key], Infinity, key);
    assert.equal(settings({ [key]: undefined })[key], Infinity);
    assert.equal(settings({ limits: { [key]: undefined } })[key], Infinity);
    for (const value of [Infinity, 16]) {
      assert.equal(settings({ [key]: value })[key], value);
      assert.equal(settings({ limits: { [key]: value } })[key], value);
    }
    for (const value of [-Infinity, NaN, -1, 0, 1.5]) assert.throws(() => settings({ [key]: value }), RangeError);
  }
});


test("bc evaluates exponents above the former implicit ceiling", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { createBytePipe, createCommandArguments } = await import("safe-bash-contracts");
  const stdin = createBytePipe(), stdout = createBytePipe(), stderr = createBytePipe();
  await stdin.writable.write(new TextEncoder().encode("2^20000\nscale=5; 2^-10001\n"));
  await stdin.close();
  const result = await createBcCommand().execute({
    command: "bc", args: createCommandArguments([]).args, cwd: "/", env: { BC_LINE_LENGTH: "0" },
    fs: createMemoryFuseFileSystem(), stdin: stdin.readable,
    stdout: stdout.writable, stderr: stderr.writable, signal: new AbortController().signal,
  });
  await stdout.close();
  await stderr.close();
  const chunks: Uint8Array[] = [];
  for await (const chunk of stdout.readable) chunks.push(chunk);
  assert.equal(result.exitCode, 0);
  assert.equal(Buffer.concat(chunks).toString("utf8"), `${2n ** 20000n}\n0\n`);
});

async function evaluate(
  program: string,
  options: Parameters<typeof createBcCommand>[0] = {},
  args: string[] = [],
  context: Partial<CommandContext> = {},
) {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const { createBytePipe, createCommandArguments } = await import("safe-bash-contracts");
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

// GNU bc names start with a lowercase letter; underscores and digits may follow.
for (const name of ["_x", "_"]) {
  test(`bc rejects leading underscores without assigning variables: ${name}`, async () => {
    assert.deepEqual(await evaluate(`${name}=7;${name}\n2`), {
      exitCode: 0, stdout: "2\n",
      stderr: "(standard_in) 1: illegal character: _\n(standard_in) 1: illegal character: _\n",
    });
    assert.deepEqual(await evaluate(`x=3\n${name}=7; x=9\nx`), {
      exitCode: 0, stdout: "3\n", stderr: "(standard_in) 2: illegal character: _\n",
    });
  });
}

for (const name of ["x_", "x_1", "longname"]) {
  test(`bc retains valid identifier characters: ${name}`, async () => {
    assert.deepEqual(await evaluate(`${name}=7;${name}\n2`), {
      exitCode: 0, stdout: "7\n2\n", stderr: "",
    });
  });
}

// GNU bc manual, Expressions / Precedence: arithmetic > assignment > comparison > ! > && > ||.
for (const [program, stdout] of [
  ["x=3<5; x\n", "1\n3\n"],
  ["x=(3<5); x\n", "1\n"],
  ["x=2+3*4; x\n", "14\n"],
  ["x=y=3<5; x; y\n", "1\n3\n3\n"],
  ["x=2; x+=3<9; x\n", "1\n5\n"],
  ["3<x=5; x\n", "1\n5\n"],
  ["a[1]=3<5; a[1]\n", "1\n3\n"],
  ["x=3&&0; x\n", "0\n3\n"],
  ["x=0||2; x\n", "1\n0\n"],
  ["!2<3\n", "0\n"],
  ["(!2)<3\n", "1\n"],
  ["!2+3\n", "0\n"],
  ["!3<2<1\n", "0\n"],
  ["!0&&0; !1||1\n", "0\n1\n"],
  ["x=!2<3; x\n", "0\n"],
  ["1+!2<3\n", "1\n"],
  ["!x=3<5; x\n", "0\n3\n"],
  ["!!2<3; -2^2; 2^3^2\n", "1\n4\n512\n"],
] as const) {
  test(`bc respects assignment and logical-not precedence: ${program.trim()}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const program of ["x=3<5\n", "!2<3\n"]) {
  test(`bc preserves precedence expression step limits: ${program.trim()}`, async () => {
    assert.deepEqual(await evaluate(program, { maxSteps: 5 }), {
      exitCode: 0, stdout: program.startsWith("!") ? "0\n" : "1\n", stderr: "",
    });
    assert.deepEqual(await evaluate(program, { maxSteps: 4 }), {
      exitCode: 1, stdout: "", stderr: "bc: bc execution exceeded maximum step limit (4)\n",
    });
  });
}

// GNU bc relational operators share one precedence and associate left to right.
for (const [program, stdout] of [
  ["3<2<1\n", "1\n"],
  ["2==2==1\n", "1\n"],
  ["2==3<1\n", "1\n"],
  ["3<2==0\n", "1\n"],
  ["(3<2)<1\n", "1\n"],
  ["3>=2>0!=0<=1\n", "1\n"],
  ["i=0; ++i<++i<++i; i\n", "1\n3\n"],
] as const) {
  test(`bc evaluates relational chains left to right: ${program.trim()}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

test("bc charges every relational chain operand to the step budget", async () => {
  const program = "3<2<1\n";
  assert.deepEqual(await evaluate(program, { maxSteps: 6 }), {
    exitCode: 0, stdout: "1\n", stderr: "",
  });
  assert.deepEqual(await evaluate(program, { maxSteps: 5 }), {
    exitCode: 1, stdout: "", stderr: "bc: bc execution exceeded maximum step limit (5)\n",
  });
});

// GNU bc: function constants use ibase at call entry, after argument evaluation.
for (const [program, stdout] of [
  ["define f() { ibase=2; return 10; }; f(); ibase; 10; f()", "10\n2\n2\n2\n"],
  ["define f() { return 10; }; ibase=16; f(); ibase; 10", "16\n16\n16\n"],
  ["define f() { ibase=2; return 10.1; }; f(); 10.1", "10.1\n2.5\n"],
  ["define g() { ibase=8; return 10; }; define f() { ibase=2; return g()+10; }; f(); ibase; 10", "12\n8\n8\n"],
  ["define f(x) { return 10; }; f(ibase=2); ibase; 10", "2\n2\n2\n"],
  ["define g(x) { return x+10; }; define f() { ibase=2; return g(10)+10; }; f(); 10", "22\n2\n"],
  ["define f(n) { if(n==0) return 10; ibase=2; return f(n-1)+10; }; f(2); ibase; 10", "14\n2\n2\n"],
] as const) {
  test(`bc preserves the call-entry input base: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const [program, stdout, line] of [
  ["1+\n2+2\n3+3\n", "4\n6\n", 2],
  ["1 +* 2\n3\n", "3\n", 1],
  ["7\n1 +* 2; 9\n3\n", "7\n3\n", 2],
  ["1+", "", 1],
] as const) {
  test(`bc recovers from syntax errors: ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program), {
      exitCode: 0, stdout, stderr: `(standard_in) ${line}: syntax error\n`,
    });
  });
}

for (const [args, file, input, stdout] of [
  [["f"], "2+2\n", "3+3\n", "4\n6\n"],
  [["-l", "f"], "2+2\n", "4+4\n", "4\n8\n"],
  [["f"], "1+1\nquit\n", "5+5\n", "2\n"],
  [["-l", "f"], "define f(x) { return(x*x) }\n", "f(3)\n", "9\n"],
] as const) {
  test(`bc processes file then stdin: ${args.join(" ")} with ${input.trim()}`, async () => {
    const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
    const fs = createMemoryFuseFileSystem();
    await writeFuseFile(fs, "/f", new TextEncoder().encode(file));
    assert.deepEqual(await evaluate(input, {}, [...args], { fs }), { exitCode: 0, stdout, stderr: "" });
  });
}

test("bc does not read stdin after a file quits", async () => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f", new TextEncoder().encode("1+1\nquit\n"));
  assert.deepEqual(await evaluate("", {}, ["f"], {
    fs, stdin: { [Symbol.asyncIterator]() { throw new Error("stdin must not be read"); } },
  }), { exitCode: 0, stdout: "2\n", stderr: "" });
});

test("bc rejects pre-aborted execution before input access or output", async (t) => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const fs = createMemoryFuseFileSystem();
  const lookup = t.mock.method(fs, "lookup");
  const write = t.mock.fn(async () => {});
  const iterator = t.mock.fn(async function* () { yield new TextEncoder().encode("1+1"); });
  for (const reason of [undefined, new Error("cancelled"), { cancelled: true }]) {
    const controller = new AbortController();
    controller.abort(reason);
    for (const args of [[], ["--expression", "1+1"], ["program.bc"]]) {
      await assert.rejects(evaluate("", {}, args, {
        fs, stdin: { [Symbol.asyncIterator]: iterator },
        signal: controller.signal, stdout: { write }, stderr: { write },
      }), error => error === controller.signal.reason);
    }
  }
  assert.equal(iterator.mock.callCount(), 0);
  assert.equal(lookup.mock.callCount(), 0);
  assert.equal(write.mock.callCount(), 0);
});

test("bc propagates cancellation during stdin collection and closes the iterator", async (t) => {
  const controller = new AbortController();
  const reason = new Error("input cancelled");
  const write = t.mock.fn(async () => {});
  let closed = false;
  const stdin = { async *[Symbol.asyncIterator]() {
    try {
      yield new TextEncoder().encode("1+");
      controller.abort(reason);
      yield new TextEncoder().encode("1");
    } finally { closed = true; }
  } };
  await assert.rejects(evaluate("", {}, [], {
    stdin, signal: controller.signal, stdout: { write }, stderr: { write },
  }), error => error === reason);
  assert.equal(closed, true);
  assert.equal(write.mock.callCount(), 0);
});

test("bc checks cancellation after reading a program file", async (t) => {
  const { createMemoryFuseFileSystem } = await import("@poe-code/safe-fs");
  const fs = createMemoryFuseFileSystem();
  const controller = new AbortController();
  const reason = new Error("file read cancelled");
  await writeFuseFile(fs, "/program.bc", new TextEncoder().encode("1+1"));
  t.mock.method(fs, "read", async () => {
    controller.abort(reason);
    return new TextEncoder().encode("1+1");
  });
  const write = t.mock.fn(async () => {});
  await assert.rejects(evaluate("", {}, ["program.bc"], {
    fs, signal: controller.signal, stdout: { write }, stderr: { write },
  }), error => error === reason);
  assert.equal(write.mock.callCount(), 0);
});

test("bc propagates cancellation at a cooperative execution yield", async (t) => {
  const controller = new AbortController();
  const reason = new Error("execution cancelled");
  const write = t.mock.fn(async () => {
    assert.equal(controller.signal.aborted, false, "must not write after cancellation");
  });
  const stderr = t.mock.fn(async () => {});
  const stdin = { async *[Symbol.asyncIterator]() {
    yield new TextEncoder().encode("while (1) { x++ }");
    const timer = setTimeout(() => controller.abort(reason), 0);
    t.after(() => clearTimeout(timer));
  } };
  await assert.rejects(evaluate("", { maxSteps: 20000 }, [], {
    stdin, signal: controller.signal, stdout: { write }, stderr: { write: stderr },
  }), error => error === reason);
  assert.ok(write.mock.callCount() > 0, "completed iterations stream output before cancellation");
  assert.equal(stderr.mock.callCount(), 0);
});

for (const destination of ["stdout", "stderr"] as const) {
  test(`bc propagates cancellation during ${destination} writes`, async (t) => {
    const controller = new AbortController();
    const reason = new Error("output cancelled");
    const write = t.mock.fn(async () => { controller.abort(reason); });
    const otherWrite = t.mock.fn(async () => {});
    await assert.rejects(evaluate(destination === "stdout" ? "1+1" : "1/0", {}, [], {
      signal: controller.signal,
      stdout: { write: destination === "stdout" ? write : otherWrite },
      stderr: { write: destination === "stderr" ? write : otherWrite },
    }), error => error === reason);
    assert.equal(write.mock.callCount(), 1);
    assert.equal(otherWrite.mock.callCount(), 0);
  });
}

for (const source of ["stdin", "stdout"] as const) {
  test(`bc propagates ${source} AbortError without a diagnostic`, async (t) => {
    const reason = new DOMException("I/O cancelled", "AbortError");
    const write = t.mock.fn(async () => {});
    const io: Partial<CommandContext> = source === "stdin"
      ? { stdin: { [Symbol.asyncIterator]() { throw reason; } } }
      : { stdout: { async write() { throw reason; } } };
    await assert.rejects(evaluate("1+1", {}, [], { ...io, stderr: { write } }), error => error === reason);
    assert.equal(write.mock.callCount(), 0);
  });
}

test("bc still reports ordinary usage and evaluation errors", async () => {
  assert.deepEqual(await evaluate("", {}, ["--invalid"]), {
    exitCode: 2, stdout: "", stderr: "bc: invalid option -- '-'\n",
  });
  assert.deepEqual(await evaluate("1/0"), {
    exitCode: 0, stdout: "", stderr: "bc: Runtime error (func=(main)): Divide by zero\n",
  });
});

for (const [expression, message] of [
  ["1/0", "Divide by zero"],
  ["1%0", "Modulo by zero"],
  ["0^-1", "Divide by zero"],
  ["sqrt(-1)", "Square root of a negative number"],
]) {
  test(`bc continues after ${expression} with a successful exit status`, async () => {
    const result = await evaluate(`3\n${expression}\n2+2\n`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "3\n4\n");
    assert.equal(result.stderr, `bc: Runtime error (func=(main)): ${message}\n`);
  });
}

test("bc unwinds failed functions and loops before continuing", async () => {
  const result = await evaluate("x=7\ndefine f(x) { print x; return 1/0; }\nf(2)\nx\nwhile (1) { sqrt(-1); 99; }\n2+2\n");
  assert.equal(result.exitCode, 0);
  assert.equal(result.stdout, "27\n4\n");
  assert.equal(result.stderr.split("\n").filter(Boolean).length, 2);
});

for (const [program, stdout, prefix] of [
  ["123", "123\n", "123"],
  ["print 123", "123", ""],
  ['"é🙂"', "é🙂", ""],
  ['print "é", "🙂"', "é🙂", "é"],
  ['"é"; "🙂"', "é🙂", "é"],
  ['1; print "é"; "🙂"', "1\né🙂", "1\né"],
  ["obase=1001; 1002", " 0001 0001\n", " 0001 0001"],
  ['define f() { print "é"; return (1); }\nf(); halt; "unused"', "é1\n", "é1"],
] as const) {
  test(`bc enforces cumulative UTF-8 output bytes: ${program}`, async () => {
    const bytes = new TextEncoder().encode(stdout).byteLength;
    for (const nested of [false, true]) {
      const exact = nested ? { limits: { maxOutputBytes: bytes } } : { maxOutputBytes: bytes };
      const short = nested ? { limits: { maxOutputBytes: bytes - 1 } } : { maxOutputBytes: bytes - 1 };
      assert.deepEqual(await evaluate(program, exact), { exitCode: 0, stdout, stderr: "" });
      assert.deepEqual(await evaluate(program, short), {
        exitCode: 1, stdout: prefix, stderr: `bc: output exceeds maximum size (${bytes - 1} bytes)\n`,
      });
    }
  });
}

test("bc stops formatting oversized numbers before materializing their digits", async (t) => {
  const original = BigInt.prototype.toString;
  let largest = 0;
  t.mock.method(BigInt.prototype, "toString", function (this: bigint, radix?: number) {
    const text = original.call(this, radix);
    largest = Math.max(largest, text.length);
    return text;
  });
  const encode = TextEncoder.prototype.encode;
  let largestEncoding = 0;
  t.mock.method(TextEncoder.prototype, "encode", function (this: TextEncoder, text = "") {
    largestEncoding = Math.max(largestEncoding, text.length);
    return encode.call(this, text);
  });
  for (const program of ["10^1000", "obase=2; 10^1000", "obase=10^1000; 1", "scale=1000; 1/3"]) {
    assert.deepEqual(await evaluate(program, { maxOutputBytes: 1 }, [], { env: { BC_LINE_LENGTH: "0" } }), {
      exitCode: 1, stdout: "", stderr: "bc: output exceeds maximum size (1 bytes)\n",
    });
  }
  assert.ok(largest <= 1, `formatted ${largest} digits before rejecting output`);
  assert.ok(largestEncoding < 100, `encoded ${largestEncoding} characters before rejecting output`);
});

for (const [program, width, stdout, prefix] of [
  ["print -123.45", "0", "-123.45", ""],
  ["obase=2; print -10.25", "0", "-1010.0100000", ""],
  ["obase=1001; print -1002.25", "0", "- 0001 0001.0250", ""],
  ["print 123456789", "10", "12345678\\\n9", "12345678\\\n"],
  ['print "é🙂",123456789', "10", "é🙂12\\\n3456789", "é🙂12\\\n"],
  ["print 123", "3", "1\\\n2\\\n3", "1\\\n2\\\n"],
] as const) {
  test(`bc admits numeric bytes at exact boundaries: ${program}, width ${width}`, async () => {
    const bytes = new TextEncoder().encode(stdout).length;
    const context = { env: { BC_LINE_LENGTH: width } };
    assert.deepEqual(await evaluate(program, { maxOutputBytes: bytes }, [], context), {
      exitCode: 0, stdout, stderr: "",
    });
    assert.deepEqual(await evaluate(program, { maxOutputBytes: bytes - 1 }, [], context), {
      exitCode: 1, stdout: prefix, stderr: `bc: output exceeds maximum size (${bytes - 1} bytes)\n`,
    });
  });
}

for (const [maxOutputBytes, stdout] of [[7, ""], [8, ""], [9, ""], [10, "10000000\\\n"], [11, "10000000\\\n"]] as const) {
  test(`bc preserves only completed wrapped segments with quota ${maxOutputBytes}`, async () => {
    assert.deepEqual(await evaluate("10^1000", { maxOutputBytes }, [], { env: { BC_LINE_LENGTH: "10" } }), {
      exitCode: 1, stdout,
      stderr: `bc: output exceeds maximum size (${maxOutputBytes} bytes)\n`,
    });
  });
}

test("bc charges the remaining byte of a UTF-8 print escape against the output quota", async () => {
  const program = 'print "a", "\\é", "b"';
  assert.deepEqual(await evaluate(program, { maxOutputBytes: 2 }), {
    exitCode: 1, stdout: "a�", stderr: "bc: output exceeds maximum size (2 bytes)\n",
  });
});

test("bc checks output quota before executing subsequent statements", async () => {
  assert.deepEqual(await evaluate('"ab"; 1/0', { maxOutputBytes: 100, limits: { maxOutputBytes: 1 } }), {
    exitCode: 1, stdout: "", stderr: "bc: output exceeds maximum size (1 bytes)\n",
  });
  for (const options of [{}, { maxOutputBytes: Infinity }, { limits: { maxOutputBytes: Infinity } }]) {
    assert.deepEqual(await evaluate('print "é🙂", 123', options), { exitCode: 0, stdout: "é🙂123", stderr: "" });
  }
});

for (const [program, expected] of [
  ["(++x) + sqrt(4); x", "3\n1\n"],
  ["x=0; x++ + sqrt(4); x", "2\n1\n"],
  ["x=0; ++x + a[0]; x", "1\n1\n"],
  ["x=1; (x+=10) + length(123); x", "14\n11\n"],
  ["scale=0; scale++ + sqrt(4); scale", "2.0\n1\n"],
  ["ibase=10; ibase-- + sqrt(4); ibase", "12\n9\n"],
  ["obase=10; obase-- + sqrt(4); obase", "13\n10\n"],
  ["1; last++ + sqrt(4)", "1\n3\n"],
  ["define f() { return (2); }\nx=0; x++ + f(); x", "2\n1\n"],
] as const) {
  test(`bc evaluates side effects once: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout: expected, stderr: "" });
  });
}

test("bc evaluates each mutation once across cooperative execution yields", async () => {
  const program = Array.from({ length: 1100 }, () => "(++x)+1").join(";") + ";x";
  const stdout = Array.from({ length: 1100 }, (_, index) => `${index + 2}\n`).join("") + "1100\n";
  assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
});

for (const [program, expected] of [
  ["1.5^4", "5.0"],
  ["scale=2; 1.09^10", "2.36"],
  ["scale=3; 1.5^-4", ".197"],
  ["scale=3; .2^-4", "625.000"],
  ["scale=0; (-1.5)^3", "-3.3"],
  ["scale=8; 1.50^2", "2.2500"],
  ["scale=2; x=1.09; x^=10; x", "2.36"],
  ["scale=5; 0^0; 2^1.9", "1\n2"],
] as const) {
  test(`bc truncates powers only after exact exponentiation: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout: `${expected}\n`, stderr: "" });
  });
}

const recursion = "define f(n) { if (n == 0) return (0); return (1+f(n-1)); }\n";

test("bc recursion is unlimited by default and accepts explicit Infinity", async () => {
  for (const options of [{}, { limits: { maxRecursionDepth: Infinity } }]) {
    assert.deepEqual(await evaluate(recursion + "f(100)", options), { exitCode: 0, stdout: "100\n", stderr: "" });
  }
});

test("bc enforces configurable recursion depth at the frame boundary", async () => {
  assert.deepEqual(await evaluate(recursion + "f(3)", { maxRecursionDepth: 4 }), { exitCode: 0, stdout: "3\n", stderr: "" });
  const result = await evaluate(recursion + "f(4)", { limits: { maxRecursionDepth: 4 } });
  assert.equal(result.exitCode, 1);
  assert.equal(result.stderr, "bc: bc function recursion depth exceeded (4)\n");
});

test("bc output bases are unlimited by default and accept explicit Infinity", async () => {
  assert.equal(settings().maxObase, Infinity);
  for (const options of [{}, { maxObase: Infinity }, { limits: { maxObase: Infinity } }]) {
    assert.deepEqual(await evaluate("obase=1001; obase; 1000; 1002; -1002; .1; 1.23; 0", options), {
      exitCode: 0, stderr: "",
      stdout: " 0001 0000\n 1000\n 0001 0001\n- 0001 0001\n.0100\n 0001.0230\n0\n",
    });
    assert.deepEqual(await evaluate("obase=9007199254740993; obase; 9007199254740992", options), {
      exitCode: 0, stderr: "",
      stdout: " 0000000000000001 0000000000000000\n 9007199254740992\n",
    });
  }
});

test("bc enforces configurable output base limits on assignments and increments", async () => {
  for (const options of [{ maxObase: 1001 }, { limits: { maxObase: 1001 } }]) {
    assert.deepEqual(await evaluate("obase=1001; 1002", options), { exitCode: 0, stdout: " 0001 0001\n", stderr: "" });
    for (const program of ["obase=1002", "obase=1001; obase++", "obase=1001; obase+=1"]) {
      const result = await evaluate(program, options);
      assert.equal(result.exitCode, 1, program);
      assert.equal(result.stderr, "bc: obase (1002) out of bounds [2, 1001]\n", program);
    }
  }
  assert.equal(settings({ maxObase: 1001, limits: { maxObase: 16 } }).maxObase, 16);
});

for (const [program, stdout] of [
  ["obase=2; 1.23", "1.0011101\n"],
  ["obase=16; 1.23", "1.3A\n"],
  ["obase=17; 1.23", " 01.03 15\n"],
  ["obase=100; 101; 1.2", " 01 01\n 01.20\n"],
] as const) {
  test(`bc formats output base digits and fractional precision: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

test("bc enforces exponent magnitude for powers and compound assignment", async () => {
  for (const expression of ["2^5", "2^-5", "x=2; x^=5", "x=2; x^=-5"]) {
    const result = await evaluate(expression, { limits: { maxExponent: 4 } });
    assert.equal(result.exitCode, 1, expression);
    assert.equal(result.stderr, "bc: exponent exceeds maximum limit (4)\n");
  }
  assert.deepEqual(await evaluate("2^4; scale=4; 2^-4", { maxExponent: 4 }), { exitCode: 0, stdout: "16\n.0625\n", stderr: "" });
  assert.equal((await evaluate("2^10001", { maxExponent: Infinity })).exitCode, 0);
});

for (const [program, stdout] of [
  ["A; F; AA; 1A; .A; A.A", "10\n15\n99\n19\n.9\n9.9\n"],
  ["ibase=8; A; F; AA; 1A; .A", "10\n15\n63\n15\n.8\n"],
  ["ibase=16; A; AA; A.A", "10\n170\n10.6\n"],
] as const) {
  test(`bc accepts hexadecimal digits: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

test("bc math library definitions can be replaced by user functions", async () => {
  assert.deepEqual(await evaluate("s(0); define s(x) { n+=1; return 7; }; s(1); n; c(0)", {}, ["-l"]), {
    exitCode: 0, stdout: "0\n7\n1\n1.00000000000000000000\n", stderr: "",
  });
  assert.deepEqual(await evaluate("define j() { return 9; }; j()", {}, ["-l"]), {
    exitCode: 0, stdout: "9\n", stderr: "",
  });
});

for (const name of ["s", "c", "a", "l", "e", "j"]) {
  test(`bc math library validates ${name} argument counts and recovers`, async () => {
    const extra = name === "j" ? "1,2,n++" : "1,n++";
    assert.deepEqual(await evaluate(`${name}()\n${name}(${extra})\nn; 2+2`, {}, ["-l"]), {
      exitCode: 0, stdout: "1\n4\n",
      stderr: `bc: Runtime error (func=(main)): Function ${name} argument count mismatch.\nbc: Runtime error (func=(main)): Function ${name} argument count mismatch.\n`,
    });
  });
}

for (const nested of [false, true]) {
  for (const maxScale of [4, 19, 20, Infinity]) {
    test(`bc math-library initialization enforces ${nested ? "nested" : "flat"} maxScale ${maxScale}`, async () => {
      const options = nested ? { limits: { maxScale } } : { maxScale };
      for (const flag of ["-l", "--mathlib"]) {
        assert.deepEqual(await evaluate("scale;1/3", options, [flag]), maxScale < 20
          ? { exitCode: 1, stdout: "", stderr: `bc: scale (20) out of bounds [0, ${maxScale}]\n` }
          : { exitCode: 0, stdout: "20\n.33333333333333333333\n", stderr: "" });
      }
    });
  }
}

test("bc rejects an incompatible math-library scale before input or expression evaluation", async () => {
  assert.deepEqual(await evaluate("", { maxScale: 4 }, ["-l", "-e", "scale=4;1/3", "/unread.bc"], {
    stdin: { [Symbol.asyncIterator]() { throw new Error("stdin must not be read"); } },
  }), { exitCode: 1, stdout: "", stderr: "bc: scale (20) out of bounds [0, 4]\n" });
});

// GNU bc libmath.b defines l(x <= 0) as (1 - 10^scale)/1.
test("bc math library returns the GNU logarithm sentinel and continues", async () => {
  assert.deepEqual(await evaluate("scale=3; l(0); l(-1); l(1); scale; scale=0; l(0); 2+2", {}, ["-l"]), {
    exitCode: 0, stdout: "-999.000\n-999.000\n0\n3\n0\n4\n", stderr: "",
  });
});

test("bc math library preserves decimal precision at default and extended scales", async () => {
  const result = await evaluate("4*a(1); s(1); c(1); l(2); e(1); j(0,1); scale=40; a(1)\n", {}, ["-l"]);
  assert.deepEqual(result, { exitCode: 0, stderr: "", stdout: [
    "3.14159265358979323844", ".84147098480789650665", ".54030230586813971740",
    ".69314718055994530941", "2.71828182845904523536", ".76519768655796655144",
    ".7853981633974483096156608458198757210492", ""
  ].join("\n") });
});

for (const [expression, expected] of [
  ["s(1)", ".8414709848078965066525023216302989996225"],
  ["c(1)", ".5403023058681397174009366074429766037323"],
  ["l(2)", ".6931471805599453094172321214581765680755"],
  ["e(1)", "2.7182818284590452353602874713526624977572"],
  ["j(0,1)", ".7651976865579665514497175261026632209092"],
  ["j(-1,1)", "-.4400505857449335159596822037189149131273"],
  ["j(1,-1)", "-.4400505857449335159596822037189149131273"],
  ["s(0); a(0); l(1); j(1,0)", "0\n0\n0\n0"],
] as const) {
  test(`bc math at scale 40: ${expression}`, async () => {
    assert.deepEqual(await evaluate(`scale=40; ${expression}`, {}, ["-l"]), { exitCode: 0, stdout: expected + "\n", stderr: "" });
  });
}

test("bc Bessel iterations obey the work quota", async () => {
  const result = await evaluate("j(100,1)", { maxSteps: 10 }, ["-l"]);
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maximum step limit/);
});

test("bc concurrent math calls retain their own scale", async () => {
  const results = await Promise.all([evaluate("scale=3; a(1)", {}, ["-l"]), evaluate("a(1)", {}, ["-l"])]);
  assert.equal(results[0]?.stdout, ".785\n");
  assert.equal(results[1]?.stdout, ".78539816339744830961\n");
});

for (const [program, expected] of [
  ["define f(x) { auto a[]; a[0]=x; if(x>1) { g=f(x-1) }; return a[0] }; a[0]=99; f(2); a[0]\n", "2\n99\n"],
  ["define f(x) { auto a[], a; a=7; a[0]=x; return a+a[0] }; a=4; a[0]=99; f(2); a; a[0]\n", "9\n4\n99\n"],
]) {
  test(`bc scopes local arrays: ${program}`, async () => {
    assert.deepEqual(await evaluate(program!), { exitCode: 0, stdout: expected, stderr: "" });
  });
}

test("bc prints parenthesized assignments but suppresses bare assignments", async () => {
  assert.deepEqual(await evaluate("(x=5); x=6; ((x+=2)); x\n"), {
    exitCode: 0, stdout: "5\n8\n8\n", stderr: "",
  });
});

// Recorded GNU bc 1.07.1 output, including evaluated and skipped right operands.
for (const [program, stdout] of [
  ["x=2;y=0;x=1&&y=4;x;y", "1\n4\n"],
  ["x=2;y=0;x=0&&y=4;x;y", "0\n0\n"],
  ["x=2;y=0;x=1||y=4;x;y", "1\n0\n"],
  ["x=2;y=0;x=0||y=4;x;y", "0\n4\n"],
  ["x=2;y=0;x+=1&&y+=4;x;y", "3\n4\n"],
  ["x=2;y=0;x-=2||y+=4;x;y", "0\n4\n"],
  ["x=2;y=0;x=1&&!y=4;x;y", "1\n4\n"],
  ["x=2;y=0;x=0||!y=4;x;y", "0\n4\n"],
  ["i=0;a[i++]=1&&a[i++]=4;i;a[0];a[1]", "2\n1\n4\n"],
  ["i=0;a[i++]=0||a[i++]=4;i;a[0];a[1]", "2\n0\n4\n"],
  ["i=0;a[i++]=0&&a[i++]=4;i;a[0];a[1]", "1\n0\n0\n"],
  ["i=0;a[i++]=1||a[i++]=4;i;a[0];a[1]", "1\n1\n0\n"],
  ["x=1&&(y=4);x;y", "1\n1\n4\n"],
  ["(x=1)&&y=4;x;y", "1\n1\n4\n"],
  ["x=0||(y=4);x;y", "1\n0\n4\n"],
  ["(x=0)||y=4;x;y", "1\n0\n4\n"],
  ["x=1&&0;x", "0\n1\n"],
  ["x=0||1;x", "1\n0\n"],
  ["0&&y=4;y", "0\n0\n"],
  ["1||y=4;y", "1\n0\n"],
  ["x=1&&y=4&&z=5;x;y;z", "1\n4\n5\n"],
  ["x=0||y=0||z=5;x;y;z", "0\n0\n5\n"],
  ["(x=1&&y=4);x;y", "1\n1\n4\n"],
  ["x=1&&(y=4&&z=5);x;y;z", "1\n1\n4\n5\n"],
  ["!x=0&&y=4;x;y", "0\n4\n"],
  ["!x=1;x;(!x=1)", "1\n0\n"],
  ["9\nx=1&&y=4;last", "9\n9\n"],
  ["print x=1&&y=4; x;y", "11\n4\n"],
] as const) {
  test(`bc preserves logical assignment printability: ${program}`, async () => {
    assert.deepEqual(await evaluate(program + "\n"), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const [program, expected] of [
  ['x=1; (++x)+sqrt(4); x', '4\n2\n'],
  ['x=1; (x+=10)+a[0]; x', '11\n11\n'],
  ['define f() { return 2; }\nx=1; (++x)+f(); x', '4\n2\n'],
  ['scale=1; (++scale)+sqrt(4); scale', '4.00\n2\n'],
  ['ibase=2; (++ibase)+sqrt(4); ibase', '5\n3\n'],
  ['obase=2; (++obase)+sqrt(4); obase', '12\n10\n'],
  ['1; (++last)+sqrt(4); last', '1\n4\n4\n'],
  ['define f() { auto x; x=1; return (++x)+sqrt(4); }\nf()', '4\n'],
  ['x=0; for(i=0;i<5000;i++) y=(++x)+sqrt(4); x; y', '5000\n5002\n'],
]) test(`bc evaluates mutations once across complex expressions: ${program}`, async () => {
  assert.deepEqual(await evaluate(program + '\n'), { exitCode: 0, stdout: expected, stderr: '' });
});

test("bc wraps numeric output at the default width and honors BC_LINE_LENGTH", async () => {
  const digits = (2n ** 300n).toString();
  for (const [env, expected] of [
    [{}, digits.slice(0, 68) + "\\\n" + digits.slice(68)],
    [{ BC_LINE_LENGTH: "0" }, digits],
    [{ BC_LINE_LENGTH: "10" }, Array.from({ length: Math.ceil(digits.length / 8) }, (_, i) => digits.slice(i * 8, i * 8 + 8)).join("\\\n")],
  ] as const) {
    assert.deepEqual(await evaluate("2^300", {}, [], { env }), { exitCode: 0, stdout: expected + "\n", stderr: "" });
  }
});

test("bc wraps 2^100 at 18 digits when BC_LINE_LENGTH is 20", async () => {
  assert.deepEqual(await evaluate("2^100", {}, [], { env: { BC_LINE_LENGTH: "20" } }), {
    exitCode: 0,
    stdout: "126765060022822940\\\n1496703205376\n",
    stderr: "",
  });
});

// Recorded GNU bc 1.07.1 output; no native calculator is needed by these tests.
for (const [program, unwrapped, wrapped] of [
  ['print "abcdefghijk"', "abcdefghijk", "abcdefgh\\\nijk"],
  ['"abcdefghijk"', "abcdefghijk", "abcdefgh\\\nijk"],
  ['print "abcd"; print "efghijk"', "abcdefghijk", "abcdefgh\\\nijk"],
  ['"abcd"; "efghijk"', "abcdefghijk", "abcdefgh\\\nijk"],
  ['print "abcd", "efghijk"', "abcdefghijk", "abcdefgh\\\nijk"],
  ['print "abcd\\nefghijklmno"', "abcd\nefghijklmno", "abcd\nefghijkl\\\nmno"],
  ['"abcd\nefghijklmno"', "abcd\nefghijklmno", "abcd\nefghijkl\\\nmno"],
  ['print "abcdefghijk"; 12', "abcdefghijk12\n", "abcdefgh\\\nijk12\n"],
  ['print 1234, "abcdefghijk"', "1234abcdefghijk", "1234abcd\\\nefghijk"],
  ['print "abcdefgh\\nijklmnopq"', "abcdefgh\nijklmnopq", "abcdefgh\nijklmnop\\\nq"],
  ['print "abcdefgh", "", "i"', "abcdefghi", "abcdefgh\\\ni"],
  ['print "ab\\tcd"; 123456789', "ab\tcd123456789\n", "ab\tcd123\\\n456789\n"],
  ['print "ab\\bcd"; 123456789', "ab\bcd123456789\n", "ab\bcd123\\\n456789\n"],
  ['print "ab\\rcd"; 123456789', "ab\rcd123456789\n", "ab\rcd123\\\n456789\n"],
] as const) {
  for (const width of ["0", "10", "70"]) {
    test(`bc wraps ASCII strings at width ${width}: ${JSON.stringify(program)}`, async () => {
      assert.deepEqual(await evaluate(program + "\n", {}, [], { env: { BC_LINE_LENGTH: width } }), {
        exitCode: 0, stdout: width === "10" ? wrapped : unwrapped, stderr: "",
      });
    });
  }
}

// Recorded GNU bc 1.07.1 output; \z is ignored, while \q emits a quote.
for (const [width, program, stdout] of [
  ["4", 'print "éé"', "é\\\né"],
  ["4", '"éé"', "é\\\né"],
  ["4", 'print "éé\\z"', "é\\\né"],
  ["4", 'print "éé\\q"', 'é\\\né\\\n"'],
  ["4", 'print "é"; print "é"', "é\\\né"],
  ["4", '"é"; "é"', "é\\\né"],
  ["4", 'print "é", "é"', "é\\\né"],
  ["4", 'print "é"; 12', "é\\\n12\n"],
  ["4", 'print "é\\z"; 12', "é\\\n12\n"],
  ["4", 'print 12, "é"', "12\\\né"],
  ["4", 'print "é\\néé"', "é\né\\\né"],
  ["4", '"é\néé"', "é\né\\\né"],
  ["5", 'print "界界"', "界\\\n界"],
  ["6", 'print "😀😀"', "😀\\\n😀"],
  ["6", 'print "éé"', "éé"],
  ["4", 'print "é"', "é"],
  ["4", 'print "aa"', "aa"],
  ["4", 'print "aaaa"', "aa\\\naa"],
  ["0", 'print "éé"; "界"; print "😀\\z"; 12', "éé界😀12\n"],
] as const) {
  test(`bc counts UTF-8 string bytes at width ${width}: ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program + "\n", {}, [], { env: { BC_LINE_LENGTH: width } }), {
      exitCode: 0, stdout, stderr: "",
    });
  });
}

for (const program of ['"é"', 'print "é"', 'print "é\\z"']) {
  test(`bc wraps UTF-8 bytes even inside a character: ${program}`, async () => {
    const chunks: Uint8Array[] = [];
    assert.deepEqual(await evaluate(program, {}, [], {
      env: { BC_LINE_LENGTH: "3" },
      stdout: { write: async bytes => { chunks.push(bytes.slice()); } },
    }), { exitCode: 0, stdout: "", stderr: "" });
    assert.equal(Buffer.concat(chunks).toString("hex"), "c35c0aa9");
  });
}

for (const program of ['"éé"', 'print "éé"', 'print "éé\\z"']) {
  test(`bc admits UTF-8 strings and continuations atomically: ${program}`, async () => {
    const context = { env: { BC_LINE_LENGTH: "4" } };
    assert.deepEqual(await evaluate(program, { maxOutputBytes: 6 }, [], context), {
      exitCode: 0, stdout: "é\\\né", stderr: "",
    });
    assert.deepEqual(await evaluate('print "ok\\n"; ' + program, { maxOutputBytes: 8 }, [], context), {
      exitCode: 1, stdout: "ok\n", stderr: "bc: output exceeds maximum size (8 bytes)\n",
    });
  });
}

for (const program of ['"abcdefghijk"', 'print "abcdefghijk"', 'print "abcdefgh\\tijk"']) {
  test(`bc counts string continuations while retaining atomic output quotas: ${program}`, async () => {
    const stdout = program.includes("\\t") ? "abcdefgh\\\n\tijk" : "abcdefgh\\\nijk";
    const context = { env: { BC_LINE_LENGTH: "10" } };
    assert.deepEqual(await evaluate(program, { maxOutputBytes: stdout.length }, [], context), {
      exitCode: 0, stdout, stderr: "",
    });
    assert.deepEqual(await evaluate('print "ok\\n"; ' + program, { maxOutputBytes: stdout.length + 2 }, [], context), {
      exitCode: 1, stdout: "ok\n", stderr: `bc: output exceeds maximum size (${stdout.length + 2} bytes)\n`,
    });
  });
}

test("bc wraps long strings at the default width and the minimum width", async () => {
  assert.deepEqual(await evaluate('"' + "a".repeat(140) + '"'), {
    exitCode: 0, stdout: ("a".repeat(68) + "\\\n").repeat(2) + "aaaa", stderr: "",
  });
  assert.deepEqual(await evaluate('print "abc\\nd"', {}, [], { env: { BC_LINE_LENGTH: "3" } }), {
    exitCode: 0, stdout: "a\\\nb\\\nc\nd", stderr: "",
  });
});

for (const [width, program, stdout] of [
  ["10", "12345678;123456789;1234567890", "12345678\n12345678\\\n9\n12345678\\\n90\n"],
  ["3", "123", "1\\\n2\\\n3\n"],
] as const) {
  test(`bc reserves the continuation and newline columns at width ${width}`, async () => {
    assert.deepEqual(await evaluate(program, {}, [], { env: { BC_LINE_LENGTH: width } }), {
      exitCode: 0, stdout, stderr: "",
    });
  });
}

for (const expression of ["s(1)", "c(1)", "a(1)", "l(2)", "e(1)", "2^10001"]) {
  test(`bc charges iterative arithmetic to maxSteps: ${expression}`, async () => {
    const result = await evaluate(expression, { maxSteps: 10 }, ["-l"]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /maximum step limit/);
  });
}

test("bc supports precision beyond a precomputed pi table", async () => {
  const result = await evaluate("scale=1100; s(1)", {}, ["-l"], { env: { BC_LINE_LENGTH: "0" } });
  assert.equal(result.exitCode, 0, result.stderr);
  assert.equal(result.stdout.length, 1102);
  assert.ok(result.stdout.startsWith(".8414709848078965066525023216302989996225"));
});

test("bc exponentials exceed floating point range and preserve nested truncation", async () => {
  const result = await evaluate("length(e(1000)); l(e(1))", {}, ["-l"]);
  assert.deepEqual(result, { exitCode: 0, stdout: "455\n.99999999999999999999\n", stderr: "" });
});

test("bc wraps print numbers across output columns and counts continuation bytes", async () => {
  const program = 'print "abc",123456789; print "\\n"; 1234567890';
  const stdout = 'abc12345\\\n6789\n12345678\\\n90\n';
  assert.deepEqual(await evaluate(program, { maxOutputBytes: stdout.length }, [], { env: { BC_LINE_LENGTH: "10" } }), { exitCode: 0, stdout, stderr: "" });
  assert.equal((await evaluate(program, { maxOutputBytes: stdout.length - 1 }, [], { env: { BC_LINE_LENGTH: "10" } })).exitCode, 1);
  for (const value of ["1", "2", "-1", "invalid", "1.5"]) {
    assert.equal((await evaluate("2^300", {}, [], { env: { BC_LINE_LENGTH: value } })).stdout, (await evaluate("2^300")).stdout);
  }
});

test("bc retains single digits in binary and resets ibase with A", async () => {
  assert.deepEqual(await evaluate("ibase=2; A; F; 9; 11; ibase=A; 19"), { exitCode: 0, stdout: "10\n15\n9\n3\n19\n", stderr: "" });
});

test("bc handles exponentially small results without allocating argument-sized precision", async () => {
  assert.deepEqual(await evaluate("e(-(10^310))", {}, ["-l"]), { exitCode: 0, stdout: "0\n", stderr: "" });
});

for (const expression of ["e(1000000000)", "j(0,1000000000)"]) {
  test(`bc checks the work budget before large precision allocation: ${expression}`, async () => {
    const result = await evaluate(expression, { maxSteps: 10 }, ["-l"]);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /maximum step limit/);
  });
}

for (const scale of [0, 20]) {
  test(`bc truncates tiny negative exponential arguments below one at scale ${scale}`, async () => {
    const program = `scale=${scale}; e(-.${"0".repeat(99)}1)`;
    assert.deepEqual(await evaluate(program, {}, ["-l"]), { exitCode: 0, stdout: scale === 0 ? "0\n" : "." + "9".repeat(scale) + "\n", stderr: "" });
  });
}

test("bc keeps small series corrections that affect final truncation", async () => {
  assert.deepEqual(await evaluate('scale=20; s(.00000000000000000001); a(.00000000000000000001); c(.00000000000000000001); j(0,.00000000000000000001)', {}, ['-l']), {
    exitCode: 0, stdout: '0\n0\n.99999999999999999999\n.99999999999999999999\n', stderr: '',
  });
});

for (const obase of [2, 10, 16, 100]) {
  test(`bc prints scaled zero in base ${obase}`, async () => {
    assert.deepEqual(await evaluate(`scale=6; obase=${obase}; 0.000000; 0/1; s(0)`, {}, ["-l"]), {
      exitCode: 0, stdout: "0\n0\n0\n", stderr: "",
    });
  });
}

test("bc Bessel function handles zero argument at default scale", async () => {
  assert.deepEqual(await evaluate("j(0,0); j(1,0)", {}, ["-l"]), {
    exitCode: 0, stdout: "1.00000000000000000000\n0\n", stderr: "",
  });
});

for (const program of ["2; missing(0)", 'print "prefix"; 1/0', 'define f() { print "prefix"; return 1/0; }\nf()']) {
  test(`bc preserves output before runtime failure: ${program}`, async () => {
    const result = await evaluate(program);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, program.startsWith("2;") ? "2\n" : "prefix");
    assert.notEqual(result.stderr, "");
  });
}


test("bc scale exceeds the former default ceiling unless explicitly limited", async () => {
  const program = "scale=3000; 1/3";
  assert.deepEqual(await evaluate(program, {}, [], { env: { BC_LINE_LENGTH: "0" } }), {
    exitCode: 0, stdout: `.${"3".repeat(3000)}\n`, stderr: "",
  });
  for (const options of [{ maxScale: 2000 }, { limits: { maxScale: 2000 } }]) {
    const result = await evaluate(program, options);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /scale \(3000\) out of bounds/);
  }
});

test("bc work exceeds the former default ceiling unless explicitly limited", async () => {
  const program = "for (i=0; i<40000; i++) { x+=1; }; x";
  assert.deepEqual(await evaluate(program), { exitCode: 0, stdout: "40000\n", stderr: "" });
  for (const options of [{ maxSteps: 250000 }, { limits: { maxSteps: 250000 } }]) {
    const result = await evaluate(program, options);
    assert.equal(result.exitCode, 1);
    assert.match(result.stderr, /maximum step limit \(250000\)/);
  }
});

test("bc input exceeds the former default ceiling unless explicitly limited", async () => {
  const program = `/*${" ".repeat(8 * 1024 * 1024)}*/1+2`;
  assert.deepEqual(await evaluate(program), { exitCode: 0, stdout: "3\n", stderr: "" });
  for (const options of [{ maxInputBytes: 8 * 1024 * 1024 }, { limits: { maxInputBytes: 8 * 1024 * 1024 } }]) {
    const result = await evaluate(program, options);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stderr, "bc: input exceeds maximum size (8388608 bytes)\n");
  }
});

// Reference values from native bc -l with scale=50 and BC_LINE_LENGTH=0.
test("bc math library matches native bc at scale 50", async () => {
  const program = "scale=50; 4*a(1); s(1); c(1); a(1); l(2); e(1); j(0,1); j(1,1); j(2,10)";
  assert.deepEqual(await evaluate(program, {}, ["-l"]), {
    exitCode: 0, stderr: "", stdout: [
      "3.14159265358979323846264338327950288419716939937508",
      ".84147098480789650665250232163029899962256306079837",
      ".54030230586813971740093660744297660373231042061792",
      ".78539816339744830961566084581987572104929234984377",
      ".69314718055994530941723212145817656807550013436025",
      "2.71828182845904523536028747135266249775724709369995",
      ".76519768655796655144971752610266322090927428975532",
      ".44005058574493351595968220371891491312737230199276",
      ".25463031368512062253171061609050061149085464625028",
      "",
    ].join("\n"),
  });
});

for (const [program, stdout] of [
  ["define f(a[], n) { return a[0]; }; x[0]=1; f(x[], x[0]=2)", "2\n"],
  ["define f(a[], b[]) { a[0]=7; return b[0]; }; x[0]=4; f(x[], x[]); x[0]", "4\n4\n"],
  ["define f(a[]) { return a[99999]; }; x[99999]=12; f(x[]); f(y[])", "12\n0\n"],
  ["define f(a[]) { return a[0]+1; }; x[0]=41; f(x[])", "42\n"],
  ["define f(a[], n) { a[0]=n; return a[0]; }; x[0]=41; f(x[], 7); x[0]", "7\n41\n"],
  ["define f(a[], a) { return a[0]+a; }; x[0]=41; f(x[], 1)", "42\n"],
  ["define f(a[], n) { if(n==0) return a[0]; a[0]+=1; return f(a[], n-1); }; x[0]=4; f(x[], 3); x[0]", "7\n4\n"],
  ["define f(a[]) { return a[0]; }; define g() { auto x[]; x[0]=8; return f(x[]); }; x[0]=99; g(); x[0]", "8\n99\n"],
] as const) {
  test(`bc passes array parameters by value: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const program of ["define f(a[]) { return a[0]; }; f(1)", "define f(a) { return a; }; f(x[])"]) {
  test(`bc recovers from scalar and array argument type mismatches: ${program}`, async () => {
    assert.deepEqual(await evaluate(`${program};9\n4\n`), {
      exitCode: 0, stdout: "4\n", stderr: "bc: Runtime error (func=(main)): Function f argument type mismatch.\n",
    });
  });
}

test("bc rejects arrays in scalar expressions", async () => {
  const result = await evaluate("x[]+1");
  assert.equal(result.exitCode, 1);
  assert.notEqual(result.stderr, "");
});

test("bc charges copied array entries to the work budget", async () => {
  const program = "define f(a[]) { return 0; }; for(i=0;i<20;i++) x[i]=i; " + "y=f(x[]);".repeat(100);
  assert.deepEqual(await evaluate(program), { exitCode: 0, stdout: "", stderr: "" });
  const result = await evaluate(program, { maxSteps: 1000 });
  assert.equal(result.exitCode, 1);
  assert.match(result.stderr, /maximum step limit/);
});

for (const [mutation, value, result] of [
  ["a[i++] = 3", 3, 3],
  ["a[i++] += 3", 13, 13],
  ["a[i++] -= 3", 7, 7],
  ["a[i++] *= 3", 30, 30],
  ["a[i++] /= 3", 3, 3],
  ["a[i++] %= 3", 1, 1],
  ["a[i++] ^= 3", 1000, 1000],
  ["++a[i++]", 11, 11],
  ["--a[i++]", 9, 9],
  ["a[i++]++", 11, 10],
  ["a[i++]--", 9, 10],
] as const) {
  test(`bc resolves array mutation indices once: ${mutation}`, async () => {
    const program = `a[0]=10; i=0; r=(${mutation}); i; a[0]; a[1]; r`;
    assert.deepEqual(await evaluate(program), {
      exitCode: 0, stdout: `1\n${value}\n0\n${result}\n`, stderr: "",
    });
  });
}

for (const [program, stdout] of [
  ["i=0; a[i++]=(i+=10); i; a[0]; a[10]", "11\n11\n0\n"],
  ["i=0; a[0]=10; a[i++]+=(i+=3); i; a[0]; a[3]", "4\n14\n0\n"],
] as const) {
  test(`bc resolves assignment indices before the right operand: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const [program, stdout] of [
  ["if (0) quit; 5", ""],
  ["1\nif (0) quit\n2\n", "1\n"],
  ["1\ndefine f() { quit; }\n2", "1\n"],
  ["1\nwhile (0) { quit; }\n2", "1\n"],
  ["1\nquit\n@", "1\n"],
  ["if (0) halt; 5", "5\n"],
  ["1; halt; 2", "1\n"],
  ['"quit"; /* quit */ 5', "quit5\n"],
] as const) {
  test(`bc distinguishes read-time quit from runtime halt: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

for (const [program, stdout, line] of [
  ["1+\n2+2\n3+3\n", "4\n6\n", 2],
  ["1 +* 2\n3\n", "3\n", 1],
  ["x=7\nx\nx=9; 1+*2; 99\nx\n", "7\n7\n", 3],
  ["1+*2\ndefine f(x) {\nreturn x+1;\n}\nf(4)\n", "5\n", 1],
  ["/* comment\ncomment */\n1+*2\n4\n", "4\n", 3],
  ["1+\\\n*2\n3\n", "3\n", 2],
  ["1+", "", 1],
  ["x=7\nif(0) {\n1+*2\nx=9\n}\nx\n", "7\n", 3],
  ["define f() {\n1+*2\nreturn 9\n}\n4\n", "4\n", 2],
  ["x=7\n{\n1+\nx=9\n}\nx\n", "7\n", 4],
] as const) {
  test(`bc recovers from a syntax error in ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program), {
      exitCode: 0, stdout, stderr: `(standard_in) ${line}: syntax error\n`,
    });
  });
}

// Recorded GNU bc output: void calls suppress a result; *a[] aliases the caller.
for (const [program, stdout] of [
  ['define py(y) { print "->",y,"<-\\n"; }; define void px(x) { print "->",x,"<-\\n"; }; py(1); px(2)', '->1<-\n0\n->2<-\n'],
  ['define void f() { x=4; return; x=9; }; 8; f(); last; x', '8\n8\n4\n'],
  ['define void f() { x+=1; }; (f()); define g() { f(); return x; }; g(); x', '2\n2\n'],
  ['define f(*a[]) { a[0]+=2; return a[0]; }; a[0]=3; f(a[]); a[0]', '5\n5\n'],
  ['define void f(*a[]) { a[99999]=12; }; f(x[]); x[99999]', '12\n'],
  ['define f(*a[], *b[]) { a[0]=7; return b[0]; }; x[0]=4; f(x[],x[]); x[0]', '7\n7\n'],
  ['define f(*a[], b[]) { a[0]=7; b[0]=9; return b[0]; }; x[0]=4; f(x[],x[]); x[0]', '9\n7\n'],
  ['define f(*a[], n) { if(n==0) return a[0]; a[0]+=1; return f(a[],n-1); }; x[0]=4; f(x[],3); x[0]', '7\n7\n'],
  ['define void f(*a[]) { a[0]+=1; }; define g() { auto x[]; x[0]=8; f(x[]); return x[0]; }; x[0]=99; g(); x[0]', '9\n99\n'],
  ['define void f(*a[]) { a[0]+=1; }; define g(a[]) { f(a[]); return a[0]; }; x[0]=4; g(x[]); x[0]', '5\n4\n'],
] as const) {
  test(`bc supports void functions and reference arrays: ${program}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

test("bc retains recursion and work limits for void reference functions", async () => {
  const program = "define void f(*a[]) { a[0]+=1; f(a[]); }; f(x[])";
  const recursion = await evaluate(program, { maxRecursionDepth: 4 });
  assert.equal(recursion.exitCode, 1);
  assert.equal(recursion.stderr, "bc: bc function recursion depth exceeded (4)\n");
  const work = await evaluate(program, { maxSteps: 100 });
  assert.equal(work.exitCode, 1);
  assert.match(work.stderr, /maximum step limit/);
});

for (const expression of ["x=f()", "f()+1", "print f()", "if(f()) x=9", "sqrt(f())"]) {
  test(`bc rejects void results in value expressions: ${expression}`, async () => {
    const result = await evaluate(`define void f() { x=7; }\n${expression}\nx\n`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "0\n");
    assert.match(result.stderr, /void function used where a value is required/);
  });
}

for (const definition of ["define f(*a) { return a; }", "define void f() { return 1; }"]) {
  test(`bc rejects invalid void and reference declarations: ${definition}`, async () => {
    const result = await evaluate(`${definition}\n2+2\n`);
    assert.equal(result.exitCode, 0);
    assert.equal(result.stdout, "4\n");
    assert.match(result.stderr, /syntax error/);
  });
}

test("bc recovers from scalar arguments for reference array parameters", async () => {
  assert.deepEqual(await evaluate("define f(*a[]) { a[0]=7; }; f(1);9\n4\n"), {
    exitCode: 0, stdout: "4\n", stderr: "bc: Runtime error (func=(main)): Function f argument type mismatch.\n",
  });
});

// GNU bc strings are statements or print items, never numeric operands.
for (const expression of [
  '1+"x"', '"x"+1', 'a="x"', 'a+="x"', 'sqrt("x")', 'f("x")',
  '("x")', '-"x"', 'a["x"]', 'if ("x") 1',
  'print 1+"x"', 'print "x"+1', 'define f() { return("x"); }',
]) {
  test(`bc rejects string operands before evaluation: ${expression}`, async () => {
    assert.deepEqual(await evaluate(`a=7\n${expression}\na\n2`), {
      exitCode: 0, stdout: "7\n2\n", stderr: "(standard_in) 2: syntax error\n",
    });
  });
}

for (const [program, stdout] of [
  ['"literal\\n"', 'literal\\n'],
  ['"first\nsecond"', 'first\nsecond'],
  ['print "a\\n", 1+2, "\\tend"', 'a\n3\tend'],
  ['if (1) "yes" else "no"', 'yes'],
] as const) {
  test(`bc preserves string statements and print items: ${JSON.stringify(program)}`, async () => {
    assert.deepEqual(await evaluate(program), { exitCode: 0, stdout, stderr: "" });
  });
}

test("bc rejects string operands before output encoding while retaining input limits", async () => {
  const program = '1+"é🙂"';
  const bytes = new TextEncoder().encode(program).byteLength;
  assert.deepEqual(await evaluate(program, { maxInputBytes: bytes, maxOutputBytes: 1 }), {
    exitCode: 0, stdout: "", stderr: "(standard_in) 1: syntax error\n",
  });
  assert.deepEqual(await evaluate(program, { maxInputBytes: bytes - 1 }), {
    exitCode: 1, stdout: "", stderr: `bc: input exceeds maximum size (${bytes - 1} bytes)\n`,
  });
});
