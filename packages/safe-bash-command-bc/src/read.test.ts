import { createMemoryFuseFileSystem } from "@poe-code/safe-fs";
import { readFuseFile, writeFuseFile } from "@poe-code/safe-fs/runtime-core";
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

test("bc read consumes numeric stdin in a file program before evaluating the remainder", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/calculator.bc", new TextEncoder().encode("a=read(); b=read(); a*b\n"));
  assert.deepEqual(await evaluate("6\n7\n2+2\n", {}, ["/calculator.bc"], { fs }), {
    exitCode: 0, stdout: "42\n4\n", stderr: "",
  });
});

// GNU bc 1.07.1 recorded results; no native process is used by these tests.
for (const [program, input, stdout] of [
  ["read(); read(); halt\n", "  -1.25 +.5\n", "-1.25\n.5\n"],
  ["ibase=16; read(); ibase=2; read(); halt\n", "FF\n10.1\n", "255\n2.5\n"],
  ["ibase=36; read(); halt\n", "ZZ\n", "1295\n"],
  ["define f() { ibase=2; return read(); }\nf(); halt\n", "10\n", "2\n"],
  ["s=0; for(i=0;i<3;i++) s+=read(); s; halt\n", "1 2 3\n", "6\n"],
  ["read(); read(); halt\n", "1\\\n2\n3\n", "12\n3\n"],
  ["read(); halt\n", "7", "7\n"],
] as const) {
  test(`bc read converts numbers under program control: ${program.trim()}`, async () => {
    const fs = createMemoryFuseFileSystem();
    const bytes = new TextEncoder().encode(program);
    await writeFuseFile(fs, "/f", bytes);
    assert.deepEqual(await evaluate(input, {}, ["/f"], { fs }), { exitCode: 0, stdout, stderr: "" });
    assert.deepEqual(await readFuseFile(fs, "/f"), bytes);
  });
}

test("bc read handles chunk boundaries and closes stdin without draining after halt", async () => {
  const fs = createMemoryFuseFileSystem();
  await writeFuseFile(fs, "/f", new TextEncoder().encode("read(); halt\n"));
  let closed = false;
  const stdin = (async function* () {
    try {
      for (const part of ["", " ", "-", "12", ".", "5\n"]) yield new TextEncoder().encode(part);
      assert.fail("read must not request another chunk after its number");
    } finally { closed = true; }
  })();
  assert.deepEqual(await evaluate("", {}, ["/f"], { fs, stdin }), { exitCode: 0, stdout: "-12.5\n", stderr: "" });
  assert.equal(closed, true);
});

test("bc read counts file and stdin bytes once, including the unconsumed remainder", async () => {
  const fs = createMemoryFuseFileSystem();
  const program = new TextEncoder().encode("read()\n");
  const input = "7\n2+2\n";
  const total = program.length + input.length;
  await writeFuseFile(fs, "/f", program);
  const totals: number[] = [];
  const context = { fs, inputBudget: { maxBytes: total, check(bytes: number) { totals.push(bytes); assert.ok(bytes <= total); } } };
  assert.deepEqual(await evaluate(input, { maxInputBytes: total }, ["/f"], context), { exitCode: 0, stdout: "7\n4\n", stderr: "" });
  assert.deepEqual(totals, [program.length, total]);
  const limited = await evaluate(input, { maxInputBytes: total - 1 }, ["/f"], { fs });
  assert.equal(limited.exitCode, 1);
  assert.equal(limited.stdout, "");
  assert.equal(limited.stderr, `bc: input exceeds maximum size (${total - 1} bytes)\n`);
  const failure = Object.assign(new Error("input budget exceeded"), { name: "BudgetExceededError" });
  await assert.rejects(evaluate(input, {}, ["/f"], { fs, inputBudget: {
    maxBytes: program.length, check(bytes) { if (bytes > program.length) throw failure; },
  } }), error => error === failure);
});

for (const [input, message] of [["", "reached end of input"], ["?\n", "expected a number"]] as const) {
  test(`bc read reports ${message} and permits the next program line`, async () => {
    assert.deepEqual(await evaluate(input, {}, ["-e", "read()\n2+2" ]), {
      exitCode: 0, stdout: "4\n", stderr: `bc: Runtime error (func=(main)): read() ${message}\n`,
    });
  });
}

test("bc read propagates cancellation and closes its input iterator", async () => {
  const controller = new AbortController();
  const reason = new Error("cancel numeric input");
  let closed = false;
  const stdin = (async function* () {
    try {
      yield new TextEncoder().encode("1");
      controller.abort(reason);
      yield new TextEncoder().encode("2\n");
    } finally { closed = true; }
  })();
  await assert.rejects(evaluate("", {}, ["-e", "read()"], { stdin, signal: controller.signal }), error => error === reason);
  assert.equal(closed, true);
});

test("bc read applies the work limit to whitespace and numeric input", async () => {
  for (const input of [" ".repeat(100), "1".repeat(100)]) {
    const result = await evaluate(input, { maxSteps: 20 }, ["-e", "read()"]);
    assert.equal(result.exitCode, 1);
    assert.equal(result.stdout, "");
    assert.equal(result.stderr, "bc: bc execution exceeded maximum step limit (20)\n");
  }
});
